/** Turn dictionary pronunciations into the phoneme symbols the voice was trained on. The same rules as app/phonetics.py. */
const VOWELS = 'AIOWYæɑɔəɛɜɪiʊuʌᵊ';
const ALLOWED = new Set(VOWELS + 'bdfhjklmnpstvwzðŋɡɹʃʒʤʧθTˈˌ ');
const PAIRS = [['n̩', 'ᵊn'], ['l̩', 'ᵊl'], ['m̩', 'ᵊm'], ['ɹ̩', 'əɹ']];
const MAP = [
  ['əʊ', 'O'], ['oʊ', 'O'], ['eɪ', 'A'], ['aɪ', 'I'], ['aʊ', 'W'], ['ɔɪ', 'Y'],
  ['tʃ', 'ʧ'], ['dʒ', 'ʤ'], ['ɝ', 'ɜɹ'], ['ɚ', 'əɹ'], ['ɫ', 'l'], ['ʍ', 'w'],
  ['r', 'ɹ'], ['g', 'ɡ'], ['ɒ', 'ɑ'], ['ɾ', 'T'], ['ɨ', 'ɪ'], ['ʉ', 'u'], ['x', 'k'],
  ['oɹ', 'ɔɹ'], ['o', 'O'], ['e', 'ɛ'], ['a', 'ɑ'], ['ɐ', 'ə'],
];

/** The voice's phonemes, or null if the transcription is partial or has sounds we can't map. */
export function fromIpa(ipa) {
  let s = ipa.trim().replace(/^[/[\]]+|[/[\]]+$/g, '').trim();
  if (!s || s.startsWith('-') || s.endsWith('-') || s.includes('…')) return null;
  s = s.normalize('NFD');
  for (const [a, b] of PAIRS) s = s.replaceAll(a, b);
  s = s.replace(/\p{M}/gu, '').replace(/[.()ːˑ‿ʰ'’-]/g, '');
  for (const [a, b] of MAP) s = s.replaceAll(a, b);
  s = s.replace(/ɜ(?!ɹ)/g, 'ɜɹ');
  if (!s || [...s].some(c => !ALLOWED.has(c)) || ![...s].some(c => VOWELS.includes(c))) return null;
  // Dictionaries mark stress before the syllable; the voice expects it before the vowel.
  return s.replace(new RegExp(`([ˈˌ])([^${VOWELS}ˈˌ ]+)(?=[${VOWELS}])`, 'gu'), '$2$1');
}
