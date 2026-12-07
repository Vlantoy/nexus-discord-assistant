import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

function parseBool(value, defaultValue) {
  if (value === undefined || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function parseIntSafe(value, defaultValue) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : defaultValue;
}

function parseList(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const config = {
  discordToken: (process.env.DISCORD_TOKEN || '').trim(),
  watchTextChannelId: (process.env.WATCH_TEXT_CHANNEL_ID || '').trim(),
  autoJoinVoiceChannelId: (process.env.AUTO_JOIN_VOICE_CHANNEL_ID || '').trim(),
  guildId: (process.env.GUILD_ID || '').trim(),

  museBotId: (process.env.MUSE_BOT_ID || '').trim(),
  readMode: (process.env.READ_MODE || 'muse_and_alerts').trim().toLowerCase(),
  voiceForwardPrefix: (process.env.VOICE_FORWARD_PREFIX || '🎙️').trim(),

  wakeWords: parseList(process.env.WAKE_WORDS || 'bé ơi,be oi,béo ơi,em bé ơi,ê bé ơi,alo bé ơi'),
  activeListenWindowSec: parseIntSafe(process.env.ACTIVE_LISTEN_WINDOW_SEC, 300),
  keepSessionActive: parseBool(process.env.KEEP_SESSION_ACTIVE, true),
  sleepReply: (process.env.SLEEP_REPLY || 'Dạ, em tạm nghỉ đây, cần gì cứ gọi Bé ơi nhé!').trim(),
  allowedSpeakerIds: parseList(process.env.ALLOWED_SPEAKER_IDS),

  sttMinDurationMs: parseIntSafe(process.env.STT_MIN_DURATION_MS, 550),
  sttMaxDurationMs: parseIntSafe(process.env.STT_MAX_DURATION_MS, 20000),
  sttSilenceMs: parseIntSafe(process.env.STT_SILENCE_MS, 850),
  sttMinRms: parseIntSafe(process.env.STT_MIN_RMS, 450),
  sttLanguage: (process.env.STT_LANGUAGE || 'vi-VN').trim(),

  ttsLanguage: (process.env.TTS_LANGUAGE || 'vi').trim(),
  ttsSlow: parseBool(process.env.TTS_SLOW, false),
  announceBareWake: parseBool(process.env.ANNOUNCE_BARE_WAKE, true),
  bareWakeReply: (process.env.BARE_WAKE_REPLY || 'Dạ, em nghe đây!').trim(),
  ignoreSttWhileSpeaking: parseBool(process.env.IGNORE_STT_WHILE_SPEAKING, true),

  mcpHttpEnabled: parseBool(process.env.MCP_HTTP_ENABLED, true),
  mcpHost: (process.env.MCP_HOST || '127.0.0.1').trim(),
  mcpPort: parseIntSafe(process.env.MCP_PORT, 3737),
  mcpAuthToken: (process.env.MCP_AUTH_TOKEN || '').trim(),
  mcpCommandHistoryLimit: parseIntSafe(process.env.MCP_COMMAND_HISTORY_LIMIT, 50),

  debugIgnoredSpeech: parseBool(process.env.DEBUG_IGNORED_SPEECH, false),
};

export function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

/**
 * Runtime state persisted across restarts (overrides from /watch, /mute, etc.)
 */
export const runtimeState = {
  watchTextChannelId: config.watchTextChannelId,
  museBotId: config.museBotId,
  readMode: config.readMode,
  ttsMuted: false,
  sttListening: true,
  lastSpokenText: '',
};

export function loadRuntimeState() {
  ensureDataDir();
  if (!fs.existsSync(STATE_FILE)) return runtimeState;
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (saved.watchTextChannelId && !config.watchTextChannelId) {
      runtimeState.watchTextChannelId = saved.watchTextChannelId;
    } else if (saved.watchTextChannelIdOverride) {
      runtimeState.watchTextChannelId = saved.watchTextChannelIdOverride;
    }
    if (saved.museBotIdOverride) {
      runtimeState.museBotId = saved.museBotIdOverride;
    }
    if (saved.readModeOverride) {
      runtimeState.readMode = saved.readModeOverride;
    }
    if (typeof saved.ttsMuted === 'boolean') runtimeState.ttsMuted = saved.ttsMuted;
    if (typeof saved.sttListening === 'boolean') runtimeState.sttListening = saved.sttListening;
  } catch (err) {
    console.warn('[Config] Failed to load state.json, using defaults:', err.message);
  }
  return runtimeState;
}

export function saveRuntimeState(patch = {}) {
  ensureDataDir();
  Object.assign(runtimeState, patch);
  const payload = {
    watchTextChannelIdOverride: runtimeState.watchTextChannelId,
    museBotIdOverride: runtimeState.museBotId,
    readModeOverride: runtimeState.readMode,
    ttsMuted: runtimeState.ttsMuted,
    sttListening: runtimeState.sttListening,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(STATE_FILE, JSON.stringify(payload, null, 2), 'utf8');
}
