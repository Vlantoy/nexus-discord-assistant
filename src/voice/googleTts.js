import { Readable } from 'node:stream';
import {
  AudioPlayerStatus,
  StreamType,
  createAudioPlayer,
  createAudioResource,
  NoSubscriberBehavior,
} from '@discordjs/voice';
import { config, runtimeState } from '../config.js';
import { cleanTextForTTS, splitTextForGoogleTTS } from '../utils/textCleaner.js';

const TTS_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://translate.google.com/',
};

/**
 * Fetch MP3 audio buffer for a single short chunk (<= 200 chars) using Google Translate TTS ("giọng Google").
 */
export async function fetchGoogleTtsChunk(chunkText, { lang = config.ttsLanguage, slow = config.ttsSlow } = {}) {
  const speed = slow ? '0.24' : '1';
  const encoded = encodeURIComponent(chunkText);

  const clients = ['tw-ob', 'gtx'];
  let lastError = null;

  for (const client of clients) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encoded}&tl=${encodeURIComponent(
      lang
    )}&total=1&idx=0&textlen=${chunkText.length}&client=${client}&ttsspeed=${speed}`;

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: TTS_HEADERS,
        signal: AbortSignal.timeout(12000),
      });

      if (!res.ok) {
        lastError = new Error(`Google TTS HTTP ${res.status} (client=${client})`);
        continue;
      }

      const contentType = res.headers.get('content-type') || '';
      const arrBuf = await res.arrayBuffer();
      const buf = Buffer.from(arrBuf);

      if (buf.length < 128 || (!contentType.includes('audio') && !contentType.includes('mpeg'))) {
        lastError = new Error(`Unexpected Google TTS response (${contentType}, ${buf.length} bytes)`);
        continue;
      }

      return buf;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('Failed to fetch Google TTS audio');
}

/**
 * Generate a soft, crisp 140ms two-tone acknowledgment chime as raw 48kHz stereo 16-bit LE PCM
 * (zero network latency — plays instantly when "Bé ơi, <lệnh>" is detected).
 */
function buildAckChimePcm() {
  const sampleRate = 48000;
  const durationSec = 0.16;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const buf = Buffer.allocUnsafe(totalSamples * 4); // stereo 16-bit LE

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const freq = t < 0.075 ? 784 : 1046.5; // G5 -> C6 pleasant soft ding
    const env = Math.sin(Math.PI * Math.min(1, t / durationSec)) * Math.exp(-t * 14);
    const val = Math.round(Math.sin(2 * Math.PI * freq * t) * env * 7000);
    buf.writeInt16LE(val, i * 4);
    buf.writeInt16LE(val, i * 4 + 2);
  }
  return buf;
}

const ACK_CHIME_PCM = buildAckChimePcm();

/**
 * Sequential Google TTS playback queue for a Discord Voice AudioPlayer.
 */
export class GoogleTtsQueue {
  constructor() {
    this.player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Pause,
      },
    });
    this.queue = [];
    this.isPlaying = false;
    this.isSpeaking = false;
    this.currentAbort = false;
    this._currentResolve = null;

    this.player.on('error', (err) => {
      console.error('[GoogleTTS] AudioPlayer error:', err.message);
      this._finishCurrentChunk();
    });

    this.player.on(AudioPlayerStatus.Idle, () => {
      this._finishCurrentChunk();
    });
  }

  _finishCurrentChunk() {
    if (this._currentResolve) {
      const resolve = this._currentResolve;
      this._currentResolve = null;
      resolve();
    }
  }

  /**
   * Queue a text message to be read aloud with Google voice.
   */
  enqueue(rawText, options = {}) {
    if (runtimeState.ttsMuted && !options.force) {
      return { queued: false, reason: 'muted' };
    }

    const cleaned = options.alreadyClean ? String(rawText || '').trim() : cleanTextForTTS(rawText, options);
    if (!cleaned) {
      return { queued: false, reason: 'empty' };
    }

    const chunks = splitTextForGoogleTTS(cleaned, 180);
    if (chunks.length === 0) {
      return { queued: false, reason: 'empty' };
    }

    const item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      text: cleaned,
      chunks,
      lang: options.lang || config.ttsLanguage,
      slow: options.slow ?? config.ttsSlow,
      source: options.source || 'channel',
    };

    if (options.priority) {
      this.queue.unshift(item);
    } else {
      this.queue.push(item);
    }

    if (!options.skipHistory) {
      runtimeState.lastSpokenText = cleaned;
    }

    if (!this.isPlaying) {
      void this._drain();
    }

    return { queued: true, id: item.id, chunks: chunks.length, queueLength: this.queue.length };
  }

  /**
   * Play a zero-latency soft chime immediately if idle (instant feedback while Muse AI thinks).
   */
  playAckChime() {
    if (runtimeState.ttsMuted || this.isSpeaking || this.isPlaying) return;
    try {
      const resource = createAudioResource(Readable.from(ACK_CHIME_PCM), {
        inputType: StreamType.Raw,
      });
      this.player.play(resource);
    } catch {
      // ignore chime error
    }
  }

  /**
   * Immediately stop playback and clear all queued TTS items.
   */
  stopAll() {
    this.queue = [];
    this.currentAbort = true;
    this.player.stop(true);
    this._finishCurrentChunk();
    this.isSpeaking = false;
  }

  /**
   * Skip only the currently playing message and continue with the next item.
   */
  skipCurrent() {
    this.currentAbort = true;
    this.player.stop(true);
    this._finishCurrentChunk();
  }

  getQueueStatus() {
    return {
      isSpeaking: this.isSpeaking,
      pendingCount: this.queue.length,
      muted: runtimeState.ttsMuted,
      lastSpokenText: runtimeState.lastSpokenText,
    };
  }

  async _drain() {
    if (this.isPlaying) return;
    this.isPlaying = true;

    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift();
        this.currentAbort = false;
        this.isSpeaking = true;

        // Prefetch chunks smoothly so sentences flow naturally without long gaps
        let nextChunkPromise = fetchGoogleTtsChunk(item.chunks[0], {
          lang: item.lang,
          slow: item.slow,
        }).catch((err) => {
          console.error('[GoogleTTS] Chunk fetch failed:', err.message);
          return null;
        });

        for (let i = 0; i < item.chunks.length; i++) {
          if (this.currentAbort) break;

          const currentBuf = await nextChunkPromise;
          if (this.currentAbort) break;

          if (i + 1 < item.chunks.length) {
            nextChunkPromise = fetchGoogleTtsChunk(item.chunks[i + 1], {
              lang: item.lang,
              slow: item.slow,
            }).catch((err) => {
              console.error('[GoogleTTS] Prefetch failed:', err.message);
              return null;
            });
          }

          if (!currentBuf) continue;

          await this._playBuffer(currentBuf);
        }
      }
    } finally {
      this.isPlaying = false;
      this.isSpeaking = false;
      this.currentAbort = false;
    }
  }

  _playBuffer(mp3Buffer) {
    return new Promise((resolve) => {
      this._currentResolve = resolve;
      try {
        const stream = Readable.from(mp3Buffer);
        const resource = createAudioResource(stream, {
          inputType: StreamType.Arbitrary,
        });
        this.player.play(resource);
      } catch (err) {
        console.error('[GoogleTTS] Failed to create AudioResource:', err.message);
        this._finishCurrentChunk();
      }
    });
  }
}
