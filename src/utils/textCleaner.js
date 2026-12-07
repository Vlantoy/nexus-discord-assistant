/**
 * Clean Discord text/markdown so Google TTS reads it naturally in Vietnamese
 * instead of pronouncing raw symbols, URLs, code blocks, or snowflake IDs.
 */

export function cleanTextForTTS(rawText, options = {}) {
  if (!rawText || typeof rawText !== 'string') return '';
  let text = rawText;

  // 1. Replace fenced code blocks with a brief spoken note
  text = text.replace(/```[\s\S]*?```/g, ' có một đoạn mã nguồn. ');

  // 2. Strip inline code backticks but keep short readable content
  text = text.replace(/`([^`]{1,60})`/g, '$1');
  text = text.replace(/`[^`]+`/g, ' đoạn mã ');

  // 3. Replace Discord custom emojis <:name:123> and <a:name:123>
  text = text.replace(/<a?:\w+:\d+>/g, ' ');

  // 4. Replace Discord timestamps <t:123456:R>
  text = text.replace(/<t:\d+(?::[tTdDfFR])?>/g, ' ');

  // 5. Replace user/channel/role mentions if not already resolved by Discord cleanContent
  text = text.replace(/<@!?\d+>/g, '');
  text = text.replace(/<#\d+>/g, '');
  text = text.replace(/<@&\d+>/g, '');

  // 6. Replace markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1');

  // 7. Replace bare URLs with a brief phrase
  text = text.replace(/https?:\/\/\S+/gi, ' có một đường dẫn ');

  // 8. Remove markdown headers, quotes, bold/italic/strikethrough/spoiler markers
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^>\s?/gm, '');
  text = text.replace(/^\s*[-*•]\s+/gm, ' ');
  text = text.replace(/\|\|([\s\S]*?)\|\|/g, '$1');
  text = text.replace(/[*_~]+/g, '');

  // 9. Remove standalone decorative emojis (keep Vietnamese diacritics & numbers & punctuation)
  text = text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ');

  // 10. Convert newlines into smooth pauses and collapse whitespace
  text = text.replace(/\r?\n+/g, '. ');
  text = text.replace(/\s*([.,!?;:])\s*/g, '$1 ');
  text = text.replace(/([.,!?;:])\1+/g, '$1');
  text = text.replace(/\s+/g, ' ').trim();

  // Optional length cap so a massive wall of text doesn't monopolize voice for 10 minutes
  const maxChars = options.maxChars ?? 1200;
  if (text.length > maxChars) {
    const cut = text.slice(0, maxChars);
    const lastBoundary = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    const trimmed = lastBoundary > maxChars * 0.5 ? cut.slice(0, lastBoundary + 1) : cut;
    text = `${trimmed} Phần còn lại bạn xem trong kênh chat nhé.`;
  }

  return text;
}

/**
 * Split cleaned text into chunks <= maxChunkLen (default 180 chars)
 * for Google Translate TTS without cutting mid-word.
 * Supports smaller firstChunkLen (default 95 chars) so the first audio packet
 * starts playing faster while subsequent chunks prefetch in parallel.
 */
export function splitTextForGoogleTTS(text, maxChunkLen = 180, firstChunkLen = 95) {
  const cleaned = (text || '').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChunkLen) {
    // If moderately long (> firstChunkLen), split cleanly after the first sentence/clause for faster Time-To-First-Audio
    if (cleaned.length > firstChunkLen) {
      const earlyBreak = cleaned.slice(0, firstChunkLen + 25).search(/[.!?…;:,]\s+/);
      if (earlyBreak >= 20 && earlyBreak + 2 < cleaned.length) {
        const first = cleaned.slice(0, earlyBreak + 1).trim();
        const rest = cleaned.slice(earlyBreak + 1).trim();
        if (first && rest) return [first, rest];
      }
    }
    return [cleaned];
  }

  // Split by sentence boundaries first
  const sentences = cleaned
    .split(/(?<=[.!?…;:\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  let current = '';
  const limitForCurrent = () => (chunks.length === 0 ? firstChunkLen : maxChunkLen);

  const pushOversized = (segment) => {
    const subParts = segment.split(/(?<=,)\s+/);
    for (const part of subParts) {
      const lim = limitForCurrent();
      if (part.length <= lim) {
        if (!current) {
          current = part;
        } else if (current.length + 1 + part.length <= lim) {
          current = `${current} ${part}`;
        } else {
          chunks.push(current);
          current = part;
        }
      } else {
        const words = part.split(/\s+/);
        for (const word of words) {
          const wLim = limitForCurrent();
          if (!current) {
            current = word.slice(0, wLim);
          } else if (current.length + 1 + word.length <= wLim) {
            current = `${current} ${word}`;
          } else {
            chunks.push(current);
            current = word.slice(0, limitForCurrent());
          }
        }
      }
    }
  };

  for (const sentence of sentences) {
    const lim = limitForCurrent();
    if (sentence.length > lim) {
      pushOversized(sentence);
    } else if (!current) {
      current = sentence;
    } else if (current.length + 1 + sentence.length <= lim) {
      current = `${current} ${sentence}`;
    } else {
      chunks.push(current);
      current = sentence;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}
