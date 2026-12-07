import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { runtimeState, saveRuntimeState } from '../config.js';

function jsonResult(data) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

/**
 * Create a fresh McpServer wired to the live NexusHub.
 * Used by BOTH the Streamable HTTP MCP server (for Muse AI) and stdio MCP bridge.
 */
export function createNexusMcpServer(hub) {
  const server = new McpServer({
    name: 'nexus-discord-voice-mcp',
    version: '1.0.0',
  });

  // 1. Get full NEXUS status
  server.tool(
    'nexus_status',
    'Get current status of NEXUS Discord Voice Bot, connected voice channel, watched text channel, TTS/STT state, unread "Bé ơi..." commands, and scheduled alerts.',
    {},
    async () => {
      const status = hub.bridge.getStatus();
      return jsonResult({
        ...status,
        unreadVoiceCommands: hub.getVoiceCommands({ unacknowledgedOnly: true }).length,
        activeAlerts: hub.listAlerts().length,
      });
    }
  );

  // 2. Speak aloud in Discord Voice Channel using Google TTS ("giọng Google")
  server.tool(
    'nexus_speak',
    'Speak text aloud in the Discord Voice Channel using Google Vietnamese voice (giọng Google). Optionally also post the message to the watched text channel.',
    {
      text: z.string().min(1).describe('Text to speak aloud in the Discord voice channel.'),
      priority: z.boolean().optional().default(false).describe('If true, speak ahead of queued messages.'),
      alsoPostToChannel: z
        .boolean()
        .optional()
        .default(false)
        .describe('If true, also post this text into the watched Discord text channel.'),
      lang: z.string().optional().describe('Override TTS language code (default: vi).'),
    },
    async ({ text, priority, alsoPostToChannel, lang }) => {
      // Start speaking FIRST so TTS fetches & plays immediately without waiting on Discord REST API
      const ttsResult = hub.bridge.speak(text, {
        priority,
        lang,
        source: 'mcp',
      });
      let posted = null;
      if (alsoPostToChannel && runtimeState.watchTextChannelId) {
        posted = await hub.bridge.sendMessage(text, {
          channelId: runtimeState.watchTextChannelId,
          speak: false,
          suppressWatcher: true,
        });
      }
      return jsonResult({ ok: true, tts: ttsResult, posted });
    }
  );

  // 3. Send message to Discord Text Channel (and optionally read it aloud)
  server.tool(
    'nexus_send_message',
    'Send a message to the watched Discord text channel (or a specific channelId). Can optionally read it aloud with Google TTS.',
    {
      content: z.string().min(1).describe('Message content to send to Discord.'),
      channelId: z.string().optional().describe('Target Discord text channel ID (defaults to watched text channel).'),
      speak: z.boolean().optional().default(true).describe('Also read this message aloud in the voice channel.'),
    },
    async ({ content, channelId, speak }) => {
      // Start TTS in parallel BEFORE awaiting Discord REST send (saves ~300-500ms latency!)
      const tts = speak
        ? hub.bridge.speak(content, { source: 'mcp-message' })
        : { queued: false, reason: 'disabled' };
      const sent = await hub.bridge.sendMessage(content, {
        channelId: channelId || runtimeState.watchTextChannelId,
        speak: false,
        suppressWatcher: true,
      });
      return jsonResult({ ok: true, message: sent, tts });
    }
  );

  // 4. Read recent messages from the watched Discord Text Channel
  server.tool(
    'nexus_read_channel',
    'Read recent messages from the watched Discord text channel (or a specified channelId).',
    {
      channelId: z.string().optional().describe('Discord text channel ID (defaults to watched text channel).'),
      limit: z.number().int().min(1).max(50).optional().default(15).describe('Number of recent messages to fetch.'),
    },
    async ({ channelId, limit }) => {
      const messages = await hub.bridge.readMessages({
        channelId: channelId || runtimeState.watchTextChannelId,
        limit,
      });
      return jsonResult({
        channelId: channelId || runtimeState.watchTextChannelId,
        count: messages.length,
        messages,
      });
    }
  );

  // 5. Get pending "Bé ơi..." voice commands spoken by the user in Discord Voice
  server.tool(
    'nexus_get_voice_commands',
    'Fetch voice commands spoken by the user in Discord Voice that matched the "Bé ơi..." wake word.',
    {
      unacknowledgedOnly: z.boolean().optional().default(true).describe('Only return unread voice commands.'),
      markAcknowledged: z.boolean().optional().default(true).describe('Mark returned commands as read.'),
      limit: z.number().int().min(1).max(50).optional().default(10),
    },
    async ({ unacknowledgedOnly, markAcknowledged, limit }) => {
      const commands = hub.getVoiceCommands({ unacknowledgedOnly, markAcknowledged, limit });
      return jsonResult({ count: commands.length, commands });
    }
  );

  // 6. Wait in real time for the next "Bé ơi..." voice command
  server.tool(
    'nexus_wait_for_voice_command',
    'Long-poll and wait (up to 55 seconds) until the user speaks a "Bé ơi..." command in the Discord Voice Channel.',
    {
      timeoutSeconds: z.number().int().min(1).max(55).optional().default(30),
    },
    async ({ timeoutSeconds }) => {
      const result = await hub.waitForVoiceCommand(timeoutSeconds);
      return jsonResult(result);
    }
  );

  // 7. Voice & Channel Control
  server.tool(
    'nexus_voice_control',
    'Control NEXUS Voice Bot: stop/skip/repeat TTS, mute/unmute voice readout, pause/resume STT listening, join/leave a voice channel, or switch watched text channel.',
    {
      action: z.enum([
        'stop',
        'skip',
        'repeat',
        'mute',
        'unmute',
        'pause_listening',
        'resume_listening',
        'join',
        'leave',
        'watch_channel',
      ]),
      channelId: z
        .string()
        .optional()
        .describe('Required for "join" (voice channel ID) or "watch_channel" (text channel ID).'),
    },
    async ({ action, channelId }) => {
      switch (action) {
        case 'stop':
          hub.bridge.stopSpeaking();
          return jsonResult({ ok: true, action });
        case 'skip':
          hub.bridge.skipSpeaking();
          return jsonResult({ ok: true, action });
        case 'repeat':
          if (!runtimeState.lastSpokenText) {
            return jsonResult({ ok: false, error: 'Chưa có nội dung nào được đọc trước đó.' });
          }
          return jsonResult({
            ok: true,
            tts: hub.bridge.speak(runtimeState.lastSpokenText, { priority: true, alreadyClean: true }),
          });
        case 'mute':
          hub.bridge.stopSpeaking();
          saveRuntimeState({ ttsMuted: true });
          return jsonResult({ ok: true, ttsMuted: true });
        case 'unmute':
          saveRuntimeState({ ttsMuted: false });
          return jsonResult({ ok: true, ttsMuted: false });
        case 'pause_listening':
          saveRuntimeState({ sttListening: false });
          return jsonResult({ ok: true, sttListening: false });
        case 'resume_listening':
          saveRuntimeState({ sttListening: true });
          return jsonResult({ ok: true, sttListening: true });
        case 'join':
          if (!channelId) throw new Error('channelId là bắt buộc cho action "join".');
          return jsonResult({ ok: true, voice: await hub.bridge.joinVoice(channelId) });
        case 'leave':
          hub.bridge.leaveVoice();
          return jsonResult({ ok: true, action });
        case 'watch_channel':
          if (!channelId) throw new Error('channelId là bắt buộc cho action "watch_channel".');
          hub.bridge.setWatchChannel(channelId);
          return jsonResult({ ok: true, watchTextChannelId: channelId });
        default:
          return jsonResult({ ok: false, error: `Unknown action: ${action}` });
      }
    }
  );

  // 8. OpenJarvis Alerts: Schedule, List, Cancel
  server.tool(
    'nexus_schedule_alert',
    'Schedule a timed OpenJarvis voice & text alert/reminder in Discord.',
    {
      message: z.string().min(1).describe('Alert message to announce when due.'),
      delaySeconds: z.number().positive().optional().describe('Delay in seconds from now (e.g. 600 for 10 minutes).'),
      fireAtIso: z.string().optional().describe('Exact ISO-8601 timestamp (alternative to delaySeconds).'),
      speak: z.boolean().optional().default(true).describe('Speak alert aloud with Google voice.'),
      postToChannel: z.boolean().optional().default(true).describe('Post alert into the watched text channel.'),
    },
    async ({ message, delaySeconds, fireAtIso, speak, postToChannel }) => {
      const alert = hub.scheduleAlert({
        message,
        delaySeconds,
        fireAtIso,
        speak,
        postToChannel,
        createdBy: 'Muse/MCP',
      });
      return jsonResult({ ok: true, alert });
    }
  );

  server.tool(
    'nexus_list_alerts',
    'List all upcoming scheduled NEXUS / OpenJarvis alerts.',
    {},
    async () => {
      const alerts = hub.listAlerts();
      return jsonResult({ count: alerts.length, alerts });
    }
  );

  server.tool(
    'nexus_cancel_alert',
    'Cancel a scheduled NEXUS / OpenJarvis alert by its ID.',
    {
      alertId: z.string().min(1).describe('The alert ID returned by nexus_schedule_alert or nexus_list_alerts.'),
    },
    async ({ alertId }) => {
      const cancelled = hub.cancelAlert(alertId);
      return jsonResult({ ok: cancelled, alertId });
    }
  );

  return server;
}
