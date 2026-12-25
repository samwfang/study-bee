/** Word comparison, hiding the answer in hints, and the offline dictionaries. The same rules as app/text.py. */
export const BLANK = '_____';
const LETTERS = /\p{L}+/gu;
const NOT_WORDY = /[^\p{L}\p{N}_]/u;
// Crude words only; real definitions are otherwise shown as the dictionary wrote them.
const UNSUITABLE = /\b(fuck|shit|cunt|bitch|whore|slut|nigg|fag|porn)/i;

let lemmas = new Map();   // "ice_cream" -> parts of speech, with "!" if it is always a proper name
let sounds = new Map();   // "bouquet" -> CMUdict pronunciation in the voice's phonemes
let irregular = {};       // { n: { mice: ["mouse"] } }
let loading;

export function useDictionaries(lemmaText, soundText, exceptions) {
  const read = text => new Map(text.trimEnd().split('\n').map(line => line.split('\t')));
  lemmas = read(lemmaText);
  sounds = read(soundText);
  irregular = exceptions;
}

export function loadDictionaries() {
  const get = async (name, as) => {
    const res = await fetch(`data/${name}`);
    if (!res.ok) throw new Error("Couldn't load the dictionary. Check your connection and refresh.");
    return res[as]();
  };
  return loading ??= Promise.all([get('lemmas.txt', 'text'), get('sounds.txt', 'text'), get('irregular.json', 'json')])
    .then(files => useDictionaries(...files))
    .catch(e => { loading = null; throw e; });
}

/** Letters only, lower case, no accents: how spellings are compared. */
export function fold(s) {
  s = s.replace(/œ/gi, 'oe').replace(/æ/gi, 'ae').normalize('NFD').toLowerCase();
  return (s.match(LETTERS) ?? []).join('');
}

const key = word => word.toLowerCase().replaceAll(' ', '_');
export const pronunciation = word => sounds.get(word.toLowerCase());
export const suitable = s => !UNSUITABLE.test(s);
export const known = word => sounds.has(word.toLowerCase()) || [...'nvar'].some(pos => forms(key(word), pos).length);

const ENDINGS = {
  n: [['s', ''], ['ses', 's'], ['ves', 'f'], ['xes', 'x'], ['zes', 'z'], ['ches', 'ch'], ['shes', 'sh'], ['men', 'man'], ['ies', 'y']],
  v: [['s', ''], ['ies', 'y'], ['es', 'e'], ['es', ''], ['ed', 'e'], ['ed', ''], ['ing', 'e'], ['ing', '']],
  a: [['er', ''], ['est', ''], ['er', 'e'], ['est', 'e']],
  r: [],
};

/** WordNet's own rules for finding dictionary forms: "mice" -> "mouse". */
function forms(word, pos) {
  const others = Object.hasOwn(irregular[pos] ?? {}, word) ? irregular[pos][word]
    : ENDINGS[pos].filter(([end]) => word.endsWith(end)).map(([end, to]) => word.slice(0, word.length - end.length) + to);
  return [word, ...others].filter(f => lemmas.get(f)?.includes(pos));
}

const baseCache = new Map();
function bases(word) {
  if (!baseCache.has(word)) baseCache.set(word, new Set([word, ...[...'nvar'].map(pos => forms(word, pos)[0]).filter(Boolean)]));
  return baseCache.get(word);
}
const related = (a, b) => [...bases(a)].some(x => bases(b).has(x));
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True if showing `token` would give away how `word` is spelled. */
function sameFamily(token, word) {
  const t = fold(token), w = fold(word);
  if (!t || !w) return false;
  if (t === w || related(t, w)) return true;
  if (new RegExp(`^${escape(w)}[\\p{L}\\p{N}_]?(s|es|ed|er|ers|ing|y|ly|est|ness)$`, 'u').test(t)) return true;
  if (w.length >= 4 && t.includes(w)) return true;
  let shared = 0;
  while (shared < Math.min(t.length, w.length) && t[shared] === w[shared]) shared++;
  return shared >= Math.max(4, Math.ceil(w.length * 3 / 4));
}

export function mentions(sentence, word) {
  if (/[ -]/.test(word)) return sentence.toLowerCase().includes(word.toLowerCase());
  return (sentence.match(LETTERS) ?? []).some(t => related(fold(t), fold(word)));
}

/** Blank out the word and its relatives. Errs on the side of hiding too much. */
export function hide(sentence, word) {
  const out = NOT_WORDY.test(word) ? sentence.replace(new RegExp(escape(word), 'giu'), BLANK) : sentence;
  const parts = word.match(LETTERS) ?? [];
  const targets = [word, ...(parts.length > 1 ? parts.filter(p => p.length > 3) : [])];
  return out
    .replace(/\p{L}+(?:['’]\p{L}+)*/gu, m => (targets.some(t => sameFamily(m, t)) ? BLANK : m))
    .replace(/[\p{L}\p{N}_]*_____[\p{L}\p{N}_]*/gu, BLANK);
}

/** Lists often capitalise every line; only keep capitals the dictionary knows. */
export function normalise(word) {
  word = word.replaceAll('’', "'").trim().split(/\s+/).join(' ');
  const lower = word.toLowerCase();
  if (word === lower || !lemmas.get(key(word))?.includes('!')) return lower;
  return word === word.toUpperCase() ? lower.replace(/(?<!\p{L})\p{L}/gu, c => c.toUpperCase()) : word;
}

const shards = new Map();
function shardOf(lemma) {
  const name = /^[a-z]/.test(lemma) ? lemma[0] : '0';
  if (!shards.has(name)) {
    shards.set(name, fetch(`data/hints/${name}.json`).then(r => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
      .catch(() => { shards.delete(name); return {}; }));
  }
  return shards.get(name);
}

/** { definition, sentence } from WordNet, and an everyday sentence from Tatoeba; any may be null. */
export async function wordnetHints(word) {
  // "Paris" should mean the city; "bouquet" shouldn't mean a person.
  const mark = word[0] !== word[0].toLowerCase() ? '^' : '';
  let definition = null, sentence = null;
  for (const pos of 'nvar') {
    for (const lemma of forms(key(word), pos)) {
      const hints = await shardOf(lemma);
      const [meaning, example] = hints[`${mark}${lemma}/${pos}`] ?? hints[`${lemma}/${pos}`] ?? [];
      definition ??= meaning ?? null;
      if (example && mentions(example, word)) sentence ??= example;
    }
  }
  const everyday = (await shardOf(fold(word)))['+' + fold(word)] ?? null;
  return { definition, sentence, everyday };
}
