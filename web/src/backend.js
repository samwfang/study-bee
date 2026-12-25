/** Everything the page asks for, answered in the browser. The server version of this file is app/static/backend.js. */
import { WORD, readFile } from './importer.js';
import { ensure } from './lookup.js';
import * as quiz from './quiz.js';
import { change, read } from './store.js';
import { clip, dropWaiting, progress } from './voice.js';
import { fold, hide, loadDictionaries, normalise } from './words.js';

export { Ear, listening } from './ear.js';
export const inBrowser = true;
export const waiting = { message: '', onchange() {} };
progress.onchange = () => {
  const p = progress.loading;
  waiting.message = p === null ? '' : 'Getting the voice ready' + (p > 0 && p < 1 ? `, ${Math.round(p * 100)}%` : '…');
  waiting.onchange();
};

const gone = () => { throw new Error('Not found'); };
const listIn = (db, id) => db.lists.find(l => l.id === +id) ?? gone();
const listWith = (db, wordId) => db.lists.find(l => l.words.some(w => w.id === +wordId)) ?? gone();
const wordIn = (db, id) => listWith(db, id).words.find(w => w.id === +id);
const inList = (id, fn) => change(db => fn(listIn(db, id), db));

function checkCurrent(list, mode, wordId) {
  const { word } = quiz.current(list, mode);
  if (word?.id !== wordId) throw new Error('The quiz moved on in another tab. Refresh to catch up.');
  return word;
}

async function reveal(listId, word) {
  const { ipa, source, source_url } = await ensure(word.text);
  return { word: word.text, ipa, source, source_url, ...quiz.askAboutFlag(listIn(read(), listId), word.id) };
}

const wordClip = (info, priority) => clip(info.text, { word: info.text, phonemes: info.phonemes }, priority);
const hintClip = (info, kind, priority) =>
  clip(`${info.text} ${info[kind]}`, { word: info.text, phonemes: info.phonemes, sentence: info[kind] }, priority);

/** Make the audio that will be wanted soon, so the next word plays at once. */
function prepare(info, nextWords) {
  dropWaiting();
  wordClip(info, 0);
  nextWords.forEach((w, i) => ensure(w).then(next => wordClip(next, i ? 4 : 1)).catch(() => {}));
  if (info.sentence) hintClip(info, 'sentence', 2);
  if (info.definition) hintClip(info, 'definition', 3);
}

const LIST = {
  GET: id => change(db => {
    const list = listIn(db, id);
    const done = new Set(quiz.covered(list, 'standard').map(w => w.id));
    return {
      id: list.id, name: list.name, words: list.words.map(({ id, text, flag }) => ({ id, text, flag, done: done.has(id) })),
      modes: Object.fromEntries(Object.keys(quiz.MODES).map(m => [m, quiz.counts(list, m)])),
    };
  }),
  DELETE: id => change(db => { db.lists = db.lists.filter(l => l.id !== +id); }),
};

const QUIZ = {
  async quiz(id, mode) {
    const { word, misses, nextWords, ...out } = inList(id, list => {
      const now = quiz.current(list, mode);
      return { ...now, nextWords: quiz.upcoming(list, mode), ...quiz.counts(list, mode), name: list.name };
    });
    if (!word) return { ...out, word_id: null };
    const info = await ensure(word.text);
    prepare(info, nextWords);
    return {
      ...out, word_id: word.id, misses, flag: word.flag, verified: info.source !== 'guess',
      definition: Boolean(info.definition), sentence: Boolean(info.sentence),
    };
  },
  words: (id, mode) => quiz.covered(listIn(read(), id), mode),
  restart: (id, mode) => inList(id, list => quiz.restart(list, mode)),
  answer(id, mode, { word_id, text }) {
    const { word, correct } = inList(id, list => {
      const asked = checkCurrent(list, mode, word_id);
      const correct = fold(text) === fold(asked.text);
      return { correct, word: quiz.answer(list, mode, correct) };
    });
    return correct ? reveal(id, word).then(r => ({ correct, ...r })) : { correct, flag: 2 };
  },
  override: (id, mode, { word_id }) => reveal(id, inList(id, list => {
    checkCurrent(list, mode, word_id);
    return quiz.override(list, mode) ?? (() => { throw new Error('There is no wrong answer to change.'); })();
  })),
  'give-up': (id, mode, { word_id }) => reveal(id, inList(id, list => {
    checkCurrent(list, mode, word_id);
    return quiz.giveUp(list, mode);
  })),
};

async function addWords(id, texts) {
  await loadDictionaries();
  const rejected = [], accepted = [];
  for (const text of texts.map(t => t.trim()).filter(Boolean)) {
    (text.length <= 60 && WORD.test(text) ? accepted : rejected).push(text);
  }
  const added = inList(id, (list, db) => {
    const have = new Set(list.words.map(w => w.text.toLowerCase()));
    const fresh = accepted.map(normalise).filter(t => !have.has(t.toLowerCase()) && have.add(t.toLowerCase()));
    for (const text of fresh) list.words.push({ id: db.nextId++, text, flag: 0, streak: 0 });
    return fresh.length;
  });
  navigator.storage?.persist?.(); // ask the browser not to clear progress when space runs low
  return { added, rejected };
}

const whole = n => (Number.isInteger(n) && n >= 0 ? n : 0);

/** Add every list from a backup file beside what's already here. Nothing in the file is trusted. */
export function restore(db, backup) {
  if (backup?.app !== 'study-bee' || !Array.isArray(backup.lists)) throw new Error("That isn't a Spelling backup.");
  for (const from of backup.lists) {
    const ids = new Map();
    const words = [], have = new Set();
    for (const w of from.words) {
      const text = String(w.text);
      if (text.length > 60 || !WORD.test(text) || have.has(text.toLowerCase())) continue;
      have.add(text.toLowerCase());
      ids.set(String(w.id), db.nextId);
      words.push({ id: db.nextId++, text, flag: Math.min(2, whole(w.flag)), streak: whole(w.streak) });
    }
    const runs = {};
    for (const [mode, r] of Object.entries(from.runs ?? {})) {
      if (!Object.hasOwn(quiz.MODES, mode)) continue;
      const seen = Object.entries(r.words ?? {}).filter(([id, s]) => ids.has(id) && ['review', 'seen', 'done'].includes(s.status));
      runs[mode] = {
        turn: whole(r.turn), current: ids.get(String(r.current)) ?? null, misses: whole(r.misses), lastReview: Boolean(r.lastReview),
        flagBefore: [0, 1].includes(r.flagBefore) ? r.flagBefore : null, next: [],
        words: Object.fromEntries(seen.map(([id, s]) => [ids.get(id), {
          status: s.status, needed: whole(s.needed), due: whole(s.due), seen: whole(s.seen), wrong: whole(s.wrong), last: whole(s.last),
        }])),
      };
    }
    db.lists.push({ id: db.nextId++, name: String(from.name).slice(0, 80) || 'Words', words, runs });
  }
  return backup.lists.length;
}

/** Same paths and answers as the server's API. */
export async function api(path, { method = 'GET', json, body } = {}) {
  const [what, id, mode, action] = path.slice(1).split('/');
  if (what === 'lists') {
    if (action) return QUIZ[action](id, mode, json);
    if (mode === 'words') return addWords(id, json.words);
    if (id) return LIST[method](id);
    if (method === 'GET') return change(db => db.lists.map(l => ({ id: l.id, name: l.name, ...quiz.counts(l, 'standard') })).reverse());
    return change(db => {
      db.lists.push({ id: db.nextId, name: json.name.trim() || 'Words', words: [], runs: {} });
      return { id: db.nextId++ };
    });
  }
  if (what === 'words') {
    if (mode === 'flag') return change(db => quiz.setFlag(listWith(db, id), +id, json.flag));
    if (method === 'DELETE') return change(db => quiz.removeWord(listWith(db, id), +id));
    const info = await ensure(wordIn(read(), id).text);
    return { text: hide(info[mode], info.text) };
  }
  if (what === 'import') return readFile(body.get('file'));
  if (what === 'backup') return { app: 'study-bee', lists: read().lists };
  if (what === 'restore') return change(db => restore(db, json));
  return gone();
}

/** A playable URL for /words/ID/audio or /words/ID/(definition|sentence)/audio. */
export async function sound(path) {
  const [, , id, kind] = path.split('/');
  const info = await ensure(wordIn(read(), id).text);
  return kind === 'audio' ? wordClip(info, 0) : hintClip(info, kind, 0);
}
