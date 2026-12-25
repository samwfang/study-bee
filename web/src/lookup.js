/**
 * Find a trustworthy pronunciation for a word, plus one definition and one sentence.
 * phonetics = the voice reading a dictionary's phonetic spelling; guess = working it out from the spelling.
 */
import { fromIpa } from './phonetics.js';
import { cached, keep } from './store.js';
import { loadDictionaries, mentions, pronunciation, suitable, wordnetHints } from './words.js';

const VERSION = 1; // raise to look every word up again
const NOTHING = { definition: null, sentence: null, ipa: [], url: null };
const wordCount = s => s.split(/\s+/).length;

async function getJson(url, seconds) {
  const res = await fetch(url, { signal: AbortSignal.timeout(seconds * 1000), referrerPolicy: 'no-referrer' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export function readFreeDictionary(entries, word) {
  const senses = entries.flatMap(e => e.meanings.flatMap(m => m.definitions.map(d => ({ ...d, part: m.partOfSpeech }))));
  const first = senses.find(d => suitable(d.definition));
  return {
    definition: first ? `${first.part}: ${first.definition}` : null,
    sentence: senses.find(d => d.example && wordCount(d.example) >= 4 && suitable(d.example) && mentions(d.example, word))?.example ?? null,
    ipa: entries.flatMap(e => e.phonetics ?? []).filter(p => p.text)
      .map(p => ({ accent: p.audio?.match(/-(\w+)\.mp3$/)?.[1] ?? null, ipa: p.text })),
    url: entries[0]?.sourceUrls?.[0] ?? null,
  };
}

async function freeDictionary(word) {
  const entries = await getJson('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word), 8);
  return entries ? readFreeDictionary(entries, word) : NOTHING;
}

/** { ipa, phonemes, url }, preferring transcriptions known to be American. */
export function pickPhonetics(word, free) {
  const first = accents => {
    for (const { accent, ipa } of free.ipa) {
      const phonemes = accents(accent) && fromIpa(ipa);
      if (phonemes) return { ipa, phonemes, url: free.url };
    }
  };
  const cmu = pronunciation(word);
  return first(a => a === 'us')
    ?? (cmu && { ipa: null, phonemes: cmu, url: 'http://www.speech.cs.cmu.edu/cgi-bin/cmudict' })
    ?? first(a => a === null) ?? first(() => true) ?? { ipa: null, phonemes: null, url: null };
}

async function lookUp(word) {
  await loadDictionaries();
  let complete = true;
  const offline = e => { console.warn('lookup', e.message); complete = false; return NOTHING; };
  const [free, plain] = await Promise.all([freeDictionary(word).catch(offline), wordnetHints(word)]);
  const { ipa, phonemes, url } = pickPhonetics(word, free);
  return {
    version: VERSION, text: word, ipa, phonemes, source: phonemes ? 'phonetics' : 'guess', source_url: url,
    // The dictionary's definition is used word for word. WordNet is only for words it doesn't have.
    definition: free.definition ?? plain.definition,
    sentence: plain.sentence ?? free.sentence ?? plain.everyday,
    complete,
  };
}

const words = new Map(); // looked up since the page opened; incomplete ones get another try next time
export function ensure(word) {
  const key = word.toLowerCase();
  if (!words.has(key)) {
    words.set(key, (async () => {
      const saved = await cached('words', key);
      if (saved?.version === VERSION && saved.complete) { await loadDictionaries(); return saved; }
      const info = await lookUp(word);
      keep('words', key, info);
      return info;
    })().catch(e => { words.delete(key); throw e; }));
  }
  return words.get(key);
}
