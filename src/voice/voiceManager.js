import {
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import OpusScript from 'opusscript';
import { config, runtimeState } from '../config.js';
import { GoogleTtsQueue } from './googleTts.js';
import { transcribeDiscordPcm } from './googleStt.js';
import { WakeWordMatcher, detectSleepPhrase } from './wakeWord.js';

/**
 * Manages the Discord Voice Channel connection (with native DAVE E2EE via @snazzah/davey),
 * Google TTS playback queue, and incoming voice STT + "Bé ơi..." Wake Word gating.
 */
export class VoiceManager {
  constructor(client, { onVoiceCommand, onBareWake } = {}) {
    this.client = client;
    this.onVoiceCommand = onVoiceCommand || (() => {});
    this.onBareWake = onBareWake || (() => {});

    this.connection = null;
    this.currentChannel = null;
    this.tts = new GoogleTtsQueue();
    this.wakeMatcher = new WakeWordMatcher(config.wakeWords, {
      keepSessionActive: config.keepSessionActive,
      windowSeconds: config.activeListenWindowSec,
    });

    this.activeUserStreams = new Set(); // Prevent duplicate simultaneous subscriptions per user
    this._speakingListenerAttached = false;
  }

  isConnected() {
    return (
      this.connection !== null &&
      this.connection.state.status !== VoiceConnectionStatus.Destroyed &&
      this.connection.state.status !== VoiceConnectionStatus.Disconnected
    );
  }

  getStatus() {
    const members = [];
    if (this.currentChannel?.members) {
      for (const [, member] of this.currentChannel.members) {
        if (!member.user.bot) {
          members.push({
            id: member.id,
            username: member.user.username,
            displayName: member.displayName,
          });
        }
      }
    }

    return {
      connected: this.isConnected(),
      connectionStatus: this.connection?.state?.status || 'disconnected',
      voiceChannelId: this.currentChannel?.id || null,
      voiceChannelName: this.currentChannel?.name || null,
      guildId: this.currentChannel?.guild?.id || null,
      humanListeners: members,
      sttListening: runtimeState.sttListening,
      tts: this.tts.getQueueStatus(),
      wakeWords: this.wakeMatcher.rawWakeWords,
      keepSessionActive: config.keepSessionActive,
      activeListenWindowSec: config.activeListenWindowSec,
      activeSessions: this.wakeMatcher.getActiveSessions(),
    };
  }

  async join(voiceChannel) {
    if (!voiceChannel || !voiceChannel.isVoiceBased?.()) {
      throw new Error('Kênh chỉ định không phải là kênh thoại (Voice Channel).');
    }

    if (this.connection && this.currentChannel?.id !== voiceChannel.id) {
      this.leave();
    }

    console.log(`[Voice] Joining voice channel #${voiceChannel.name} (${voiceChannel.id})...`);

    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: voiceChannel.guild.id,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: false, // REQUIRED to receive user voice audio!
      selfMute: false,
    });

    this.connection = connection;
    this.currentChannel = voiceChannel;
    this._speakingListenerAttached = false;

    connection.subscribe(this.tts.player);

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        console.warn('[Voice] Disconnected permanently, cleaning up connection.');
        this.leave();
      }
    });

    connection.on('error', (err) => {
      console.error('[Voice] Connection error:', err.message);
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
      console.log(`[Voice] Connected & Ready in #${voiceChannel.name} (DAVE E2EE enabled).`);
      this._attachReceiver(connection);

      // Send a tiny greeting so Discord UDP voice + DAVE outbound speaking state warms up immediately
      this.speak('Nexus đã sẵn sàng!', {
        priority: true,
        alreadyClean: true,
        skipHistory: true,
        source: 'join-greeting',
      });
    } catch (err) {
      this.leave();
      throw new Error(`Không thể kết nối vào kênh thoại #${voiceChannel.name}: ${err.message}`);
    }

    return this.getStatus();
  }

  leave() {
    this.tts.stopAll();
    this.activeUserStreams.clear();
    if (this.connection) {
      try {
        this.connection.destroy();
      } catch {
        // Ignore already destroyed
      }
      this.connection = null;
    }
    this.currentChannel = null;
    this._speakingListenerAttached = false;
    console.log('[Voice] Left voice channel.');
  }

  speak(text, options = {}) {
    if (!this.isConnected()) {
      return { queued: false, reason: 'not_in_voice_channel' };
    }
    return this.tts.enqueue(text, options);
  }

  stopSpeaking() {
    this.tts.stopAll();
  }

  skipSpeaking() {
    this.tts.skipCurrent();
  }

  _attachReceiver(connection) {
    if (this._speakingListenerAttached) return;
    this._speakingListenerAttached = true;

    const receiver = connection.receiver;

    receiver.speaking.on('start', (userId) => {
      if (!runtimeState.sttListening) return;
      if (this.activeUserStreams.has(userId)) return;

      // Ignore own voice echo while TTS is playing (configurable)
      if (config.ignoreSttWhileSpeaking && this.tts.isSpeaking) {
        if (config.debugIgnoredSpeech) {
          console.log(`[Voice-DBG] Ignored speaking start from ${userId} (bot is currently speaking)`);
        }
        return;
      }

      // Check allowed speaker allowlist (if configured)
      if (config.allowedSpeakerIds.length > 0 && !config.allowedSpeakerIds.includes(userId)) {
        return;
      }

      // Ignore bots
      const member = this.currentChannel?.guild?.members?.cache?.get(userId);
      if (member?.user?.bot) return;

      if (config.debugIgnoredSpeech) {
        console.log(`[Voice-DBG] Speaking started: ${member?.displayName || userId}`);
      }

      this._captureUserUtterance(receiver, userId, member);
    });
  }

  _captureUserUtterance(receiver, userId, member) {
    this.activeUserStreams.add(userId);

    const opusStream = receiver.subscribe(userId, {
      end: {
        behavior: EndBehaviorType.AfterSilence,
        duration: config.sttSilenceMs,
      },
    });

    // Decode packet-by-packet with OpusScript so a single DTX/DAVE transition frame
    // NEVER kills the rest of the user's utterance!
    const opusDecoder = new OpusScript(48000, 2, OpusScript.Application.VOIP);
    const pcmChunks = [];
    let totalBytes = 0;
    let packetCount = 0;
    let decodeErrors = 0;
    let finalized = false;

    // 48kHz * 2ch * 2bytes = 192,000 bytes/sec
    const maxBytes = Math.floor((config.sttMaxDurationMs / 1000) * 192000);

    const finish = async () => {
      if (finalized) return;
      finalized = true;
      this.activeUserStreams.delete(userId);

      try {
        opusStream.destroy();
      } catch {
        // ignore
      }
      try {
        opusDecoder.delete();
      } catch {
        // ignore
      }

      if (config.debugIgnoredSpeech) {
        console.log(
          `[Voice-DBG] Utterance ended: packets=${packetCount}, decodeErrors=${decodeErrors}, bytes=${totalBytes}`
        );
      }

      if (totalBytes === 0) return;

      const pcmBuffer = Buffer.concat(pcmChunks, totalBytes);
      await this._processCapturedAudio(pcmBuffer, userId, member);
    };

    const safetyTimer = setTimeout(() => {
      void finish();
    }, config.sttMaxDurationMs + 1500);

    opusStream.on('data', (packet) => {
      if (finalized || !packet || packet.length === 0) return;
      packetCount++;

      // Skip standard 3-byte Discord Opus silence frame [0xf8, 0xff, 0xfe]
      if (packet.length === 3 && packet[0] === 0xf8 && packet[1] === 0xff && packet[2] === 0xfe) {
        return;
      }

      try {
        const pcm = opusDecoder.decode(packet);
        if (pcm && pcm.length > 0) {
          pcmChunks.push(pcm);
          totalBytes += pcm.length;
          if (totalBytes >= maxBytes) {
            clearTimeout(safetyTimer);
            void finish();
          }
        }
      } catch {
        decodeErrors++;
      }
    });

    opusStream.on('end', () => {
      clearTimeout(safetyTimer);
      void finish();
    });

    opusStream.on('close', () => {
      clearTimeout(safetyTimer);
      void finish();
    });

    opusStream.on('error', (err) => {
      if (config.debugIgnoredSpeech) {
        console.warn('[Voice-DBG] opusStream error:', err.message);
      }
      clearTimeout(safetyTimer);
      void finish();
    });
  }

  async _processCapturedAudio(pcmBuffer, userId, member) {
    const result = await transcribeDiscordPcm(pcmBuffer);
    if (result.skipped || !result.transcript) {
      if (config.debugIgnoredSpeech) {
        console.log(
          `[Voice-DBG] Skipped STT: reason=${result.reason}, durationMs=${result.durationMs}, rms=${result.rms}`
        );
      }
      return;
    }

    const displayName = member?.displayName || member?.user?.username || `User-${userId.slice(-4)}`;

    // Check ALL Google STT alternative hypotheses so if alt[0] mishears "Bé ơi" as something else
    // while alt[1..4] got "Bé ơi" right, we still catch it cleanly!
    const candidates =
      Array.isArray(result.alternatives) && result.alternatives.length > 0
        ? result.alternatives
        : [result.transcript];

    // Prioritize sleep phrase across all STT alternatives when already in an active session
    let parsed = { matched: false };
    if (this.wakeMatcher.hasActiveWindow(userId)) {
      const sleepCand = candidates.find((c) => detectSleepPhrase(c));
      if (sleepCand) {
        parsed = this.wakeMatcher.parse(sleepCand, userId);
      }
    }

    if (!parsed.matched) {
      for (const candidate of candidates) {
        const attempt = this.wakeMatcher.parse(candidate, userId);
        if (attempt.matched) {
          parsed = attempt;
          break;
        }
      }
    }

    if (!parsed.matched) {
      if (config.debugIgnoredSpeech) {
        const altNote = candidates.length > 1 ? ` | alts=${JSON.stringify(candidates.slice(1))}` : '';
        console.log(
          `[STT-Ignored] ${displayName}: "${result.transcript}"${altNote} (rms=${result.rms}, dur=${result.durationMs}ms, no wake word)`
        );
      }
      return;
    }

    // Handle bare "Bé ơi" (no command yet) -> open active listen window + optional reply
    if (parsed.isBareWake) {
      console.log(`[WakeWord] ${displayName} called "${parsed.wakeWord}" -> opening ${config.activeListenWindowSec}s window`);
      this.wakeMatcher.openActiveWindow(userId, config.activeListenWindowSec);
      if (config.announceBareWake && config.bareWakeReply) {
        this.speak(config.bareWakeReply, {
          priority: true,
          alreadyClean: true,
          skipHistory: true,
          source: 'wake-ack',
        });
      }
      await this.onBareWake({ userId, displayName, rawText: parsed.rawText });
      return;
    }

    // Handle instant local voice controls (e.g. "ngắt đi bé", "dừng đọc", "đọc lại")
    if (parsed.localAction) {
      console.log(`[VoiceControl] ${displayName} -> ${parsed.localAction} ("${parsed.command}")`);
      this._handleLocalVoiceAction(parsed.localAction, userId);
      return;
    }

    console.log(`[VoiceCommand] ${displayName} (${parsed.wakeWord}): "${parsed.command}"`);

    // Play an instant zero-latency soft chime so user gets immediate feedback while Muse AI thinks
    this.tts.playAckChime();

    await this.onVoiceCommand({
      userId,
      displayName,
      wakeWord: parsed.wakeWord,
      viaActiveWindow: parsed.viaActiveWindow,
      command: parsed.command,
      rawText: parsed.rawText,
      confidence: result.confidence,
      durationMs: result.durationMs,
      timestamp: new Date().toISOString(),
    });
  }

  _handleLocalVoiceAction(action, userId = null) {
    switch (action) {
      case 'sleep_session':
        this.wakeMatcher.clearActiveWindow(userId);
        this.stopSpeaking();
        if (config.sleepReply) {
          this.speak(config.sleepReply, {
            priority: true,
            alreadyClean: true,
            skipHistory: true,
            source: 'sleep-ack',
          });
        }
        break;
      case 'stop_tts':
        this.stopSpeaking();
        break;
      case 'repeat_tts':
        if (runtimeState.lastSpokenText) {
          this.speak(runtimeState.lastSpokenText, { priority: true, alreadyClean: true, source: 'repeat' });
        }
        break;
      case 'mute_tts':
        this.stopSpeaking();
        runtimeState.ttsMuted = true;
        break;
      case 'unmute_tts':
        runtimeState.ttsMuted = false;
        this.speak('Đã bật lại giọng đọc.', { priority: true, alreadyClean: true, skipHistory: true, force: true });
        break;
      default:
        break;
    }
  }
}
