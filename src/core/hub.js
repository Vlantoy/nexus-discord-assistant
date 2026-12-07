import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, DATA_DIR, ensureDataDir, runtimeState } from '../config.js';

const ALERTS_FILE = path.join(DATA_DIR, 'alerts.json');

/**
 * Central NEXUS Hub: bridges Discord Voice/Text events, OpenJarvis Alerts,
 * and the MCP Server (for Muse AI / external MCP agents).
 */
export class NexusHub extends EventEmitter {
  constructor() {
    super();
    this.voiceCommands = [];
    this.alerts = new Map();
    this.alertTimers = new Map();

    // Runtime bridge handlers populated by DiscordBot
    this.bridge = {
      getStatus: () => ({ ready: false }),
      speak: () => ({ queued: false, reason: 'bot_not_ready' }),
      stopSpeaking: () => {},
      skipSpeaking: () => {},
      sendMessage: async () => {
        throw new Error('Discord bot is not ready yet.');
      },
      readMessages: async () => [],
      joinVoice: async () => {
        throw new Error('Discord bot is not ready yet.');
      },
      leaveVoice: () => {},
      setWatchChannel: () => {},
    };
  }

  attachBridge(handlers) {
    Object.assign(this.bridge, handlers);
  }

  // ---------------------------------------------------------------------------
  // Voice Command Inbox ("Bé ơi..." -> Muse AI via Discord and/or MCP)
  // ---------------------------------------------------------------------------
  pushVoiceCommand(entry) {
    const record = {
      id: `cmd_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      acknowledged: false,
      ...entry,
      timestamp: entry.timestamp || new Date().toISOString(),
    };

    this.voiceCommands.push(record);
    if (this.voiceCommands.length > config.mcpCommandHistoryLimit) {
      this.voiceCommands.splice(0, this.voiceCommands.length - config.mcpCommandHistoryLimit);
    }

    this.emit('voiceCommand', record);
    return record;
  }

  getVoiceCommands({ unacknowledgedOnly = true, limit = 10, markAcknowledged = false } = {}) {
    let items = unacknowledgedOnly
      ? this.voiceCommands.filter((c) => !c.acknowledged)
      : [...this.voiceCommands];

    if (limit > 0 && items.length > limit) {
      items = items.slice(items.length - limit);
    }

    if (markAcknowledged) {
      for (const item of items) {
        item.acknowledged = true;
      }
    }

    return items;
  }

  ackVoiceCommands(ids = []) {
    const idSet = new Set(ids);
    let count = 0;
    for (const cmd of this.voiceCommands) {
      if (idSet.size === 0 || idSet.has(cmd.id)) {
        if (!cmd.acknowledged) {
          cmd.acknowledged = true;
          count++;
        }
      }
    }
    return count;
  }

  waitForVoiceCommand(timeoutSec = 30) {
    // Return immediately if there's already an unacknowledged command waiting
    const pending = this.getVoiceCommands({ unacknowledgedOnly: true, limit: 1, markAcknowledged: true });
    if (pending.length > 0) {
      return Promise.resolve({ timedOut: false, command: pending[0] });
    }

    const clampedMs = Math.max(1, Math.min(55, timeoutSec)) * 1000;
    return new Promise((resolve) => {
      const onCmd = (cmd) => {
        clearTimeout(timer);
        cmd.acknowledged = true;
        resolve({ timedOut: false, command: cmd });
      };

      const timer = setTimeout(() => {
        this.off('voiceCommand', onCmd);
        resolve({ timedOut: true, command: null });
      }, clampedMs);

      this.once('voiceCommand', onCmd);
    });
  }

  // ---------------------------------------------------------------------------
  // OpenJarvis Alerts & Scheduled Reminders
  // ---------------------------------------------------------------------------
  loadAlerts() {
    ensureDataDir();
    if (!fs.existsSync(ALERTS_FILE)) return;
    try {
      const list = JSON.parse(fs.readFileSync(ALERTS_FILE, 'utf8'));
      if (!Array.isArray(list)) return;
      for (const alert of list) {
        if (alert && alert.id && alert.fireAt && !alert.fired) {
          this.alerts.set(alert.id, alert);
          this._armAlertTimer(alert);
        }
      }
    } catch (err) {
      console.warn('[Hub] Failed to load alerts.json:', err.message);
    }
  }

  _saveAlerts() {
    ensureDataDir();
    const active = Array.from(this.alerts.values()).filter((a) => !a.fired);
    fs.writeFileSync(ALERTS_FILE, JSON.stringify(active, null, 2), 'utf8');
  }

  scheduleAlert({ message, delaySeconds, fireAtIso, speak = true, postToChannel = true, createdBy = 'NEXUS' }) {
    let fireAtMs;
    if (typeof delaySeconds === 'number' && Number.isFinite(delaySeconds) && delaySeconds > 0) {
      fireAtMs = Date.now() + Math.round(delaySeconds * 1000);
    } else if (fireAtIso) {
      fireAtMs = Date.parse(fireAtIso);
    }

    if (!fireAtMs || Number.isNaN(fireAtMs)) {
      throw new Error('Cần truyền delaySeconds (> 0) hoặc fireAtIso hợp lệ.');
    }

    const alert = {
      id: `alt_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      message: String(message || '').trim(),
      fireAt: new Date(fireAtMs).toISOString(),
      speak: Boolean(speak),
      postToChannel: Boolean(postToChannel),
      createdBy,
      createdAt: new Date().toISOString(),
      fired: false,
    };

    if (!alert.message) {
      throw new Error('Nội dung thông báo (alert) không được để trống.');
    }

    this.alerts.set(alert.id, alert);
    this._saveAlerts();
    this._armAlertTimer(alert);
    return alert;
  }

  listAlerts() {
    return Array.from(this.alerts.values())
      .filter((a) => !a.fired)
      .sort((a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt));
  }

  cancelAlert(alertId) {
    const timer = this.alertTimers.get(alertId);
    if (timer) {
      clearTimeout(timer);
      this.alertTimers.delete(alertId);
    }
    const existed = this.alerts.delete(alertId);
    if (existed) this._saveAlerts();
    return existed;
  }

  _armAlertTimer(alert) {
    const delayMs = Math.max(250, Date.parse(alert.fireAt) - Date.now());
    // Node setTimeout max is ~24.8 days
    const safeDelay = Math.min(delayMs, 2147483000);

    const timer = setTimeout(async () => {
      if (Date.parse(alert.fireAt) - Date.now() > 1000) {
        this._armAlertTimer(alert);
        return;
      }
      this.alertTimers.delete(alert.id);
      alert.fired = true;
      this.alerts.delete(alert.id);
      this._saveAlerts();

      console.log(`[Alert] Firing ${alert.id}: "${alert.message}"`);

      if (alert.postToChannel && runtimeState.watchTextChannelId) {
        try {
          await this.bridge.sendMessage(`🔔 **NEXUS Alert**: ${alert.message}`, {
            channelId: runtimeState.watchTextChannelId,
            speak: false, // We speak explicitly below to avoid double-reading
            suppressWatcher: true,
          });
        } catch (err) {
          console.error('[Alert] Failed to post alert to Discord:', err.message);
        }
      }

      if (alert.speak) {
        this.bridge.speak(`Thông báo từ Nexus: ${alert.message}`, {
          priority: true,
          source: 'alert',
        });
      }
    }, safeDelay);

    this.alertTimers.set(alert.id, timer);
  }
}
