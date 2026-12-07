/**
 * Vietnamese Wake Word & Continuous Conversation Session Engine ("Bé ơi..." / "ngắt đi bé")
 * for OpenJarvis Voice Layer.
 *
 * Modes:
 * - SLEEPING (default): Only reacts when utterance starts with "Bé ơi..." (ignores all casual chatter).
 * - ACTIVE (5-minute sliding window): Triggered by "Bé ơi" or "Bé ơi, <lệnh>". You can talk naturally
 *   without repeating "Bé ơi" every turn! Auto-sleeps on "ngắt đi bé" / "tắt đi bé" / "nghỉ đi bé"
 *   OR automatically after 5 minutes (300s) of silence.
 */

export function stripVietnameseDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function normalizeForMatch(str) {
  return stripVietnameseDiacritics(str)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class WakeWordMatcher {
  constructor(
    wakeWords = ['bé ơi', 'be oi', 'béo ơi', 'em bé ơi', 'ê bé ơi', 'alo bé ơi'],
    options = {}
  ) {
    this.setWakeWords(wakeWords);
    this.keepSessionActive = options.keepSessionActive ?? true;
    this.defaultWindowSec = options.windowSeconds ?? 300; // 5 minutes
    this.activeWindows = new Map(); // userId -> expiresAtMs
  }

  setWakeWords(wakeWords) {
    const cleaned = (wakeWords || [])
      .map((w) => String(w || '').trim())
      .filter(Boolean);
    this.rawWakeWords = cleaned.length > 0 ? cleaned : ['bé ơi'];

    const normalizedSet = new Set();
    for (const w of this.rawWakeWords) {
      const n = normalizeForMatch(w);
      if (n) normalizedSet.add(n);
    }
    this.normalizedWakeWords = Array.from(normalizedSet).sort((a, b) => b.length - a.length);
  }

  openActiveWindow(userId, windowSeconds = this.defaultWindowSec) {
    if (!userId || !windowSeconds || windowSeconds <= 0) return;
    this.activeWindows.set(userId, Date.now() + windowSeconds * 1000);
  }

  clearActiveWindow(userId) {
    if (userId) this.activeWindows.delete(userId);
  }

  hasActiveWindow(userId) {
    if (!userId) return false;
    const expiresAt = this.activeWindows.get(userId);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
      this.activeWindows.delete(userId);
      return false;
    }
    return true;
  }

  getActiveSessions() {
    const now = Date.now();
    const list = [];
    for (const [userId, expiresAt] of this.activeWindows.entries()) {
      if (expiresAt > now) {
        list.push({ userId, remainingSeconds: Math.round((expiresAt - now) / 1000) });
      } else {
        this.activeWindows.delete(userId);
      }
    }
    return list;
  }

  /**
   * Parse a transcribed utterance and decide whether it should trigger NEXUS / Muse AI.
   */
  parse(transcript, userId = null, windowSeconds = this.defaultWindowSec) {
    const rawText = String(transcript || '').trim();
    if (!rawText) return { matched: false };

    const isCurrentlyActive = this.hasActiveWindow(userId);

    // 1. If already in ACTIVE conversation mode, check sleep/mute phrases FIRST (even without "Bé ơi")
    if (isCurrentlyActive && detectSleepPhrase(rawText)) {
      this.clearActiveWindow(userId);
      return {
        matched: true,
        isBareWake: false,
        viaActiveWindow: true,
        wakeWord: '(sleep-trigger)',
        command: rawText,
        localAction: 'sleep_session',
        rawText,
      };
    }

    const origWords = rawText.split(/\s+/).filter(Boolean);
    const normWords = origWords.map((w) => normalizeForMatch(w));

    const leadingFillers = new Set(['a', 'o', 'oi', 'e', 'nay', 'hey', 'hi', 'alo', 'em', 'ne']);

    let startIdx = 0;
    while (startIdx < Math.min(2, normWords.length) && leadingFillers.has(normWords[startIdx])) {
      if (this._matchAt(normWords, startIdx)) break;
      startIdx++;
    }

    // Match wake word ONLY at start of utterance (index 0, or right after a 1-word leading filler)
    const candidateIndices = startIdx > 0 ? [0, startIdx] : [0];

    for (const idx of candidateIndices) {
      if (idx >= normWords.length) continue;
      const match = this._matchAt(normWords, idx);
      if (match) {
        const afterWords = origWords.slice(idx + match.wordCount);
        const command = afterWords
          .join(' ')
          .replace(/^[,.:;!?…\-–—\s]+/, '')
          .trim();

        // Bare "Bé ơi" -> wake up & start/refresh 5-minute continuous conversation session
        if (!command) {
          this.openActiveWindow(userId, windowSeconds);
          return {
            matched: true,
            isBareWake: true,
            viaActiveWindow: false,
            wakeWord: match.wakeWord,
            command: '',
            localAction: null,
            rawText,
          };
        }

        // Check if user said "Bé ơi, ngắt đi / nghỉ đi / tắt đi"
        if (detectSleepPhrase(command)) {
          this.clearActiveWindow(userId);
          return {
            matched: true,
            isBareWake: false,
            viaActiveWindow: false,
            wakeWord: match.wakeWord,
            command,
            localAction: 'sleep_session',
            rawText,
          };
        }

        // Keep conversation session alive (sliding 5-min window) or single-shot depending on config
        if (this.keepSessionActive) {
          this.openActiveWindow(userId, windowSeconds);
        } else {
          this.clearActiveWindow(userId);
        }

        return {
          matched: true,
          isBareWake: false,
          viaActiveWindow: false,
          wakeWord: match.wakeWord,
          command,
          localAction: detectLocalVoiceAction(command),
          rawText,
        };
      }
    }

    // 2. Continuous Conversation Mode: user is already in an active 5-minute session!
    if (isCurrentlyActive) {
      const command = rawText.replace(/^[,.:;!?…\-–—\s]+/, '').trim();
      const normCmd = normalizeForMatch(command);

      // Ignore tiny 1-syllable filler grunts ("ừ", "à", "ờ", "hả") so mic noises don't spam Muse
      const tinyGrumble = new Set(['u', 'uh', 'um', 'a', 'o', 'ha', 'oi', 'da', 'vang', 'ok', 'oke']);
      if (command.length < 2 || tinyGrumble.has(normCmd)) {
        // Still keep window alive without forwarding meaningless grunt
        this.openActiveWindow(userId, windowSeconds);
        return { matched: false };
      }

      if (this.keepSessionActive) {
        // Refresh 5-minute sliding timer on every real spoken turn!
        this.openActiveWindow(userId, windowSeconds);
      } else {
        this.clearActiveWindow(userId);
      }

      return {
        matched: true,
        isBareWake: false,
        viaActiveWindow: true,
        wakeWord: '(active-session)',
        command,
        localAction: detectLocalVoiceAction(command),
        rawText,
      };
    }

    return { matched: false };
  }

  _matchAt(normWords, startIdx) {
    for (const wake of this.normalizedWakeWords) {
      const wakeTokens = wake.split(' ');
      if (startIdx + wakeTokens.length > normWords.length) continue;

      let ok = true;
      for (let j = 0; j < wakeTokens.length; j++) {
        if (normWords[startIdx + j] !== wakeTokens[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        return { wakeWord: wake, wordCount: wakeTokens.length };
      }
    }
    return null;
  }
}

/**
 * Natural Vietnamese phrases to end the continuous conversation session and go back to sleep
 * (waiting for "Bé ơi" again).
 */
export function detectSleepPhrase(text) {
  const norm = normalizeForMatch(text);
  if (!norm) return false;

  const exactOrPrefix = [
    'ngat di',
    'ngat di be',
    'ngat di em',
    'ngat mic',
    'ngat ket noi',
    'ngat tro chuyen',
    'tat di be',
    'tat di em',
    'tat nghe',
    'tat mic',
    'tat tro ly',
    'nghi di be',
    'nghi di em',
    'tam nghi di be',
    'tam nghi nhe',
    'ngu di be',
    'ngu di em',
    'dung nghe',
    'ngung nghe',
    'thoi nhe be',
    'thoi nha be',
    'thoi nhe em',
    'thoi nha em',
    'thoi khong hoi nua',
    'khong hoi nua',
    'xong roi be',
    'tam biet be',
    'bye be',
    'bye bye be',
    'off di be',
    'mute di be',
  ];

  for (const phrase of exactOrPrefix) {
    if (
      norm === phrase ||
      norm.startsWith(`${phrase} `) ||
      norm.endsWith(` ${phrase}`)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Built-in local voice controls so the user can interrupt Google TTS hands-free.
 */
export function detectLocalVoiceAction(command) {
  const norm = normalizeForMatch(command);
  if (!norm) return null;

  if (
    /^(dung doc|ngung doc|im lang|im di|tat tieng|dung lai|stop|skip|bo qua)$/.test(norm) ||
    norm.startsWith('dung doc ') ||
    norm.startsWith('ngung doc ')
  ) {
    return 'stop_tts';
  }

  if (/^(doc lai|nhac lai|noi lai|repeat)$/.test(norm)) {
    return 'repeat_tts';
  }

  if (/^(tat doc|mute|tat giong)$/.test(norm)) {
    return 'mute_tts';
  }

  if (/^(bat doc|unmute|bat giong|mo tieng)$/.test(norm)) {
    return 'unmute_tts';
  }

  return null;
}
