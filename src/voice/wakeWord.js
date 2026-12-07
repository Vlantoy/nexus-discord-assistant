/**
 * Vietnamese Wake Word Engine ("Bé ơi...") for OpenJarvis Voice Layer.
 *
 * Ensures casual conversation, background noise, or STT glitches are NEVER
 * forwarded to Muse AI — only utterances intentionally triggered with "Bé ơi..."
 * (or within a short active follow-up window right after a bare "Bé ơi").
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

/**
 * Build regexes matching configured wake words at the start of the utterance
 * (optionally preceded by a 1-2 word Vietnamese conversational filler like "à", "ơi", "ê", "này", "hey").
 */
export class WakeWordMatcher {
  constructor(wakeWords = ['bé ơi', 'be oi', 'béo ơi', 'bé oi', 'vé ơi', 'em bé ơi']) {
    this.setWakeWords(wakeWords);
    this.activeWindows = new Map(); // userId -> expiresAtMs
  }

  setWakeWords(wakeWords) {
    const cleaned = (wakeWords || [])
      .map((w) => String(w || '').trim())
      .filter(Boolean);
    this.rawWakeWords = cleaned.length > 0 ? cleaned : ['bé ơi'];

    // Build sorted list (longest first) of normalized wake phrases
    const normalizedSet = new Set();
    for (const w of this.rawWakeWords) {
      const n = normalizeForMatch(w);
      if (n) normalizedSet.add(n);
    }
    this.normalizedWakeWords = Array.from(normalizedSet).sort((a, b) => b.length - a.length);
  }

  openActiveWindow(userId, windowSeconds) {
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

  /**
   * Parse a transcribed utterance and decide whether it should trigger NEXUS / Muse AI.
   *
   * Returns:
   * - { matched: false } -> ignore silently (prevents noise / meaningless errors)
   * - { matched: true, isBareWake: true, wakeWord, rawText } -> user only said "Bé ơi"
   * - { matched: true, isBareWake: false, wakeWord, command, localAction, rawText } -> ready to route!
   */
  parse(transcript, userId = null) {
    const rawText = String(transcript || '').trim();
    if (!rawText) return { matched: false };

    // Map each word in original text to its normalized token so we can slice the original Vietnamese command cleanly
    const origWords = rawText.split(/\s+/).filter(Boolean);
    const normWords = origWords.map((w) => normalizeForMatch(w));

    // Optional short leading fillers people naturally say before "Bé ơi"
    const leadingFillers = new Set(['a', 'o', 'oi', 'e', 'nay', 'hey', 'hi', 'alo', 'em', 'ne']);

    let startIdx = 0;
    while (startIdx < Math.min(2, normWords.length) && leadingFillers.has(normWords[startIdx])) {
      // Check if wake word already starts at startIdx (e.g. "em bé ơi")
      if (this._matchAt(normWords, startIdx)) break;
      startIdx++;
    }

    // Match ONLY at the start of the utterance (index 0, or right after a 1-word leading filler)
    // to prevent accidental triggers in the middle of normal conversation.
    const candidateIndices = startIdx > 0 ? [0, startIdx] : [0];

    for (const idx of candidateIndices) {
      const match = this._matchAt(normWords, idx);
      if (match) {
        const afterWords = origWords.slice(idx + match.wordCount);
        const command = afterWords
          .join(' ')
          .replace(/^[,.:;!?…\-–—\s]+/, '')
          .trim();

        if (!command) {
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

        // Clear any open follow-up window once we got a full command
        this.clearActiveWindow(userId);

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

    // Fallback: if the user JUST said bare "Bé ơi" within the active listen window
    if (this.hasActiveWindow(userId)) {
      this.clearActiveWindow(userId);
      const command = rawText.replace(/^[,.:;!?…\-–—\s]+/, '').trim();
      if (command.length >= 2) {
        return {
          matched: true,
          isBareWake: false,
          viaActiveWindow: true,
          wakeWord: '(active-window)',
          command,
          localAction: detectLocalVoiceAction(command),
          rawText,
        };
      }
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
