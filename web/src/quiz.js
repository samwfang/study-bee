/**
 * Which word comes next, and what an answer does to it. The same rules as app/quiz.py, on plain objects.
 *
 * list = { id, name, words: [{ id, text, flag, streak }], runs: { [mode]: run } }
 * Flags decide what comes back: red asks for two more clean tries, yellow for one. A miss turns the word red.
 */
export const MODES = {
  standard: () => true,
  full: () => true,
  red: w => w.flag === 2,
  flagged: w => w.flag >= 1,
  endless: () => true,
};
export const SOON = 4, LATER = 10; // how many other words pass before a red or yellow word returns
export const STREAK = 3;           // clean tries in a row before offering to remove a flag
const AHEAD = 2;                   // new words chosen early, so their audio can be made in advance

const UNSEEN = { status: 'new', needed: 0, due: 0, seen: 0, wrong: 0, last: 0 };
const gap = flag => (flag === 2 ? SOON : LATER);
const pick = items => items[Math.floor(Math.random() * items.length)];
const soonest = items => items.reduce((a, b) => (b.due < a.due ? b : a));

function getRun(list, mode) {
  return list.runs[mode] ??= { turn: 0, current: null, misses: 0, lastReview: false, flagBefore: null, next: [], words: {} };
}
const row = (run, word) => ({ ...UNSEEN, ...run.words[word.id], ...word });
const pool = (list, mode) => list.words.filter(MODES[mode]).map(w => row(getRun(list, mode), w));
const find = (list, id) => list.words.find(w => w.id === id);

/** { word, misses }, choosing a new word if needed. word is null when the run is finished. */
export function current(list, mode) {
  const run = getRun(list, mode);
  const asked = find(list, run.current);
  if (asked && run.words[asked.id]?.status !== 'done') return { word: row(run, asked), misses: run.misses };
  const word = choose(run, mode, pool(list, mode));
  Object.assign(run, { current: word?.id ?? null, misses: 0, flagBefore: null, lastReview: word?.status === 'review' });
  return { word, misses: 0 };
}

function choose(run, mode, words) {
  const review = words.filter(w => w.status === 'review');
  const due = review.filter(w => w.due <= run.turn);
  const fresh = words.filter(w => w.status === 'new');
  // Never two reviews in a row while there are words left to reach, so repeats can't crowd them out.
  if (due.length && !(fresh.length && run.lastReview)) return soonest(due);
  if (fresh.length) return run.next.map(id => fresh.find(w => w.id === id)).find(Boolean) ?? pick(fresh);
  if (mode === 'endless' && words.length) {
    const rest = Math.min(SOON, Math.floor(words.length / 2));
    const rested = words.filter(w => run.turn - w.last >= rest);
    const weights = rested.map(w => (1 + w.flag * 2.5 + Math.min(w.wrong, 4)) * (run.turn - w.last + 1));
    let at = Math.random() * weights.reduce((a, b) => a + b, 0);
    return rested.find((w, i) => (at -= weights[i]) < 0) ?? rested.at(-1);
  }
  return review.length ? soonest(review) : null;
}

/** The new words this run will reach next. */
export function upcoming(list, mode) {
  const run = getRun(list, mode);
  const fresh = pool(list, mode).filter(w => w.status === 'new' && w.id !== run.current);
  run.next = run.next.filter(id => fresh.some(w => w.id === id));
  while (run.next.length < Math.min(AHEAD, fresh.length)) run.next.push(pick(fresh.filter(w => !run.next.includes(w.id))).id);
  return run.next.map(id => find(list, id).text);
}

/** Count a wrong try and turn the word red, remembering its flag so an override can restore it. */
function miss(list, mode, word) {
  const run = getRun(list, mode);
  if (word.flag !== 2) {
    run.flagBefore = word.flag;
    find(list, word.id).flag = 2;
  }
  run.misses++;
}

/** Record a right or wrong answer and return the word. A wrong answer leaves the word open for another try. */
export function answer(list, mode, correct) {
  const { word, misses } = current(list, mode);
  if (correct) finish(list, mode, word, !misses);
  else miss(list, mode, word);
  return word;
}

/** The student says their last answer was right: forget that miss, and the red flag it caused, and accept it. */
export function override(list, mode) {
  const run = getRun(list, mode);
  const { word, misses } = current(list, mode);
  if (!misses) return null;
  if (misses === 1 && run.flagBefore !== null) find(list, word.id).flag = run.flagBefore;
  run.misses--;
  return answer(list, mode, true);
}

export function giveUp(list, mode) {
  let { word, misses } = current(list, mode);
  if (!misses) {
    miss(list, mode, word);
    word = current(list, mode).word;
  }
  finish(list, mode, word, false);
  return word;
}

function finish(list, mode, word, clean) {
  const run = getRun(list, mode);
  const turn = ++run.turn;
  const passedReview = clean && word.status === 'review';
  const needed = mode === 'full' || (mode === 'endless' && clean && !passedReview) ? 0
    : passedReview ? Math.min(word.needed - 1, word.flag) : word.flag;
  run.words[word.id] = {
    status: needed ? 'review' : mode === 'endless' ? 'seen' : 'done',
    needed, due: turn + (passedReview ? LATER : gap(word.flag)),
    seen: word.seen + 1, wrong: word.wrong + !clean, last: turn,
  };
  Object.assign(run, { current: null, misses: 0, flagBefore: null });
  find(list, word.id).streak = clean ? word.streak + 1 : 0;
  if (!clean) reschedule(list, word.id, word.flag, run);
}

/** Flagging a finished word puts it back in rotation; clearing the flag takes it out.
 *  Setting the flag it already has just means "keep it". */
export function setFlag(list, id, flag) {
  const word = find(list, id);
  const changed = word.flag !== flag;
  Object.assign(word, { flag, streak: 0 });
  if (!changed) return;
  // A flag chosen by hand wins over whatever an override would have restored.
  for (const run of Object.values(list.runs)) if (run.current === id) run.flagBefore = null;
  reschedule(list, id, flag);
}

/** Bring every run that has already covered this word in line with its flag. */
function reschedule(list, id, flag, skip) {
  for (const [mode, run] of Object.entries(list.runs)) {
    const w = run.words[id];
    if (!w || mode === 'full' || run === skip || run.current === id) continue;
    if (mode === 'endless' && w.status === 'seen') continue; // endless already favours flagged words
    Object.assign(w, { status: flag ? 'review' : mode === 'endless' ? 'seen' : 'done', needed: flag, due: run.turn + gap(flag) });
  }
}

/** streak is set only when it's time to ask whether the flag is still needed. */
export function askAboutFlag(list, id) {
  const { flag, streak } = find(list, id);
  return { flag, streak: flag && streak >= STREAK ? streak : null };
}

export function restart(list, mode) {
  delete list.runs[mode];
}

export function removeWord(list, id) {
  list.words = list.words.filter(w => w.id !== id);
  for (const run of Object.values(list.runs)) {
    delete run.words[id];
    if (run.current === id) Object.assign(run, { current: null, misses: 0, flagBefore: null });
  }
}

export function counts(list, mode) {
  const words = pool(list, mode);
  return {
    mode, total: words.length, answered: getRun(list, mode).turn,
    done: words.filter(w => w.status === 'done').length, reached: words.filter(w => w.seen > 0).length,
  };
}

/** Words safe to show mid-run: finished ones, or in endless mode any reached except the one being asked. */
export function covered(list, mode) {
  const { current } = getRun(list, mode);
  return pool(list, mode)
    .filter(w => w.id !== current && (w.status === 'done' || (mode === 'endless' && w.seen)))
    .map(w => ({ id: w.id, text: w.text, flag: w.flag, missed: w.wrong > 0 }));
}
