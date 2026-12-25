/** Shaping what the voice model produces. The same steps as app/voice.py. */
export const RATE = 24000;
const FRAME = RATE / 100; // 10 ms
export const LEAD_IN = 'ðə wˈɜɹd ɪz: '; // "The word is:"

function peak(a, from = 0, to = a.length) {
  let p = 0;
  for (let i = from; i < Math.min(to, a.length); i++) p = Math.max(p, Math.abs(a[i]));
  return p;
}

/** Drop the lead-in by cutting in the pause after it. Null if there is no clear pause. */
export function afterLeadIn(audio) {
  const quiet = [];
  for (let i = 0; i < audio.length - FRAME; i += FRAME) quiet.push(peak(audio, i, i + FRAME) < 0.02);
  let best = { length: 0, end: 0 }, start = null;
  [...quiet, false].forEach((q, i) => {
    if (q) start ??= i;
    else if (start !== null) {
      // The lead-in ends at about 0.85 s. Later pauses are inside or after the word itself.
      if (start >= 60 && start <= 115 && i < quiet.length && i - start >= best.length) best = { length: i - start, end: i };
      start = null;
    }
  });
  return best.length >= 8 ? audio.slice((best.end - 6) * FRAME) : null;
}

/** Trimmed, evenly loud WAV bytes. */
export function tidy(audio) {
  const top = peak(audio);
  if (!(top > 1e-4)) throw new Error('silent audio');
  let first = Infinity, last = 0;
  for (let i = 0; i * FRAME < audio.length; i++) if (peak(audio, i * FRAME, (i + 1) * FRAME) / top > 0.04) { first = Math.min(first, i); last = i; }
  const a = audio.slice(Math.max(0, first - 8) * FRAME, (last + 16) * FRAME).map(v => v / top);
  let energy = 0, voiced = 0;
  for (const v of a) if (Math.abs(v) > 0.02) { energy += v * v; voiced++; }
  const gain = Math.min(1, 0.18 / Math.sqrt(energy / voiced)) * 0.95;

  const pad = RATE / 10;
  const wav = new DataView(new ArrayBuffer(44 + (a.length + 2 * pad) * 2));
  const text = (at, s) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); wav.setUint32(4, wav.byteLength - 8, true); text(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
  wav.setUint32(24, RATE, true); wav.setUint32(28, RATE * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
  text(36, 'data'); wav.setUint32(40, wav.byteLength - 44, true);
  a.forEach((v, i) => wav.setInt16(44 + (pad + i) * 2, v * gain * 32767, true));
  return wav.buffer;
}

/** Split a sentence so the word itself can use its dictionary pronunciation: [[text, isWord], ...] */
export function splitAround(sentence, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return sentence.split(new RegExp(`(?<![\\p{L}\\p{N}_])(${escaped})(?![\\p{L}\\p{N}_])`, 'iu')).map((text, i) => [text, i % 2 === 1]);
}
