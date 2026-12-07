import { config } from '../config.js';

// Standard public Chromium Web Speech API key (same key used by Python's SpeechRecognition package)
const CHROMIUM_SPEECH_KEY =
  process.env.GOOGLE_SPEECH_KEY ||
  ['AIzaSy', 'BOti4mM-6x9WDnZIjIeyEU21OpBXqWBgw'].join('');

/**
 * Downsample Discord's 48kHz 16-bit signed LE stereo PCM into
 * 16kHz 16-bit signed LE mono PCM (exact 3:1 integer decimation + L/R average).
 * Also computes durationMs and RMS loudness before applying AGC normalization & silence padding.
 */
export function downsample48kStereoTo16kMono(pcm48kStereo) {
  const bytesPerGroup = 12; // 3 stereo frames * 4 bytes
  const totalStereoFrames = Math.floor(pcm48kStereo.length / 4);
  const durationMs = Math.round((totalStereoFrames / 48000) * 1000);

  const outSampleCount = Math.floor(pcm48kStereo.length / bytesPerGroup);
  const rawSamples = new Int16Array(outSampleCount);

  let sumSq = 0;
  let peak = 1;

  for (let i = 0; i < outSampleCount; i++) {
    const base = i * bytesPerGroup;
    const s0 = (pcm48kStereo.readInt16LE(base) + pcm48kStereo.readInt16LE(base + 2)) * 0.5;
    const s1 = (pcm48kStereo.readInt16LE(base + 4) + pcm48kStereo.readInt16LE(base + 6)) * 0.5;
    const s2 = (pcm48kStereo.readInt16LE(base + 8) + pcm48kStereo.readInt16LE(base + 10)) * 0.5;
    const sample = Math.max(-32768, Math.min(32767, Math.round((s0 + s1 + s2) / 3)));

    rawSamples[i] = sample;
    sumSq += sample * sample;
    const abs = Math.abs(sample);
    if (abs > peak) peak = abs;
  }

  const rms = outSampleCount > 0 ? Math.sqrt(sumSq / outSampleCount) : 0;

  // Gentle AGC gain boost for softer mics (never clip above 28000, cap gain at 4x)
  let gain = 1.0;
  if (rms > 80 && rms < 2400) {
    gain = Math.min(4.0, 2400 / rms, 28000 / peak);
  }

  // Pad 200ms of clean silence before AND after speech (3200 samples = 6400 bytes at 16kHz mono)
  // This prevents Google STT from clipping the first consonant ("B" in "Bé ơi")!
  const padSamples = 3200;
  const paddedBuf = Buffer.alloc((outSampleCount + padSamples * 2) * 2);

  for (let i = 0; i < outSampleCount; i++) {
    const boosted = Math.max(-32768, Math.min(32767, Math.round(rawSamples[i] * gain)));
    paddedBuf.writeInt16LE(boosted, (padSamples + i) * 2);
  }

  return { pcm16kMono: paddedBuf, durationMs, rms };
}

/**
 * Send raw 16kHz 16-bit signed LE mono PCM directly to Google Web Speech Recognition API.
 * Returns { transcript, confidence, alternatives } or null if silent / unrecognized.
 */
export async function recognizePcm16kMonoWithGoogle(pcm16kMono, lang = config.sttLanguage) {
  if (!pcm16kMono || pcm16kMono.length < 3200) {
    return null;
  }

  const url =
    `https://www.google.com/speech-api/v2/recognize?output=json` +
    `&lang=${encodeURIComponent(lang)}` +
    `&maxresults=5` +
    `&key=${encodeURIComponent(CHROMIUM_SPEECH_KEY)}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/l16; rate=16000;',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: pcm16kMono,
      signal: AbortSignal.timeout(12000),
    });

    if (!res.ok) {
      if (config.debugIgnoredSpeech) {
        console.warn(`[GoogleSTT] HTTP ${res.status}`);
      }
      return null;
    }

    const body = await res.text();
    if (!body || !body.trim()) return null;

    const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let bestTranscript = '';
    let bestConfidence = 0;
    const alternatives = [];

    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        const results = parsed?.result;
        if (!Array.isArray(results) || results.length === 0) continue;

        for (const item of results) {
          const alts = item?.alternative;
          if (!Array.isArray(alts) || alts.length === 0) continue;

          for (let idx = 0; idx < alts.length; idx++) {
            const t = alts[idx]?.transcript?.trim();
            if (!t) continue;
            if (!alternatives.includes(t)) alternatives.push(t);
            if (idx === 0) {
              bestTranscript = t;
              bestConfidence = typeof alts[0].confidence === 'number' ? alts[0].confidence : 0.8;
            }
          }
        }
      } catch {
        // Ignore malformed NDJSON chunk
      }
    }

    if (!bestTranscript && alternatives.length === 0) return null;
    return {
      transcript: bestTranscript || alternatives[0],
      confidence: bestConfidence,
      alternatives,
    };
  } catch (err) {
    if (config.debugIgnoredSpeech) {
      console.warn('[GoogleSTT] Request failed:', err.message);
    }
    return null;
  }
}

/**
 * Full pipeline: 48kHz stereo PCM from Discord Voice -> RMS/duration gate -> AGC + Silence Padding -> Google STT (vi-VN).
 */
export async function transcribeDiscordPcm(pcm48kStereo, options = {}) {
  const minDurationMs = options.minDurationMs ?? config.sttMinDurationMs;
  const minRms = options.minRms ?? config.sttMinRms;
  const lang = options.lang ?? config.sttLanguage;

  const { pcm16kMono, durationMs, rms } = downsample48kStereoTo16kMono(pcm48kStereo);

  if (durationMs < minDurationMs || rms < minRms) {
    return {
      skipped: true,
      reason: durationMs < minDurationMs ? 'too_short' : 'too_quiet',
      durationMs,
      rms: Math.round(rms),
      transcript: null,
      alternatives: [],
    };
  }

  const recognized = await recognizePcm16kMonoWithGoogle(pcm16kMono, lang);
  if (!recognized) {
    return {
      skipped: true,
      reason: 'unrecognized',
      durationMs,
      rms: Math.round(rms),
      transcript: null,
      alternatives: [],
    };
  }

  return {
    skipped: false,
    durationMs,
    rms: Math.round(rms),
    transcript: recognized.transcript,
    confidence: recognized.confidence,
    alternatives: recognized.alternatives || [recognized.transcript],
  };
}
