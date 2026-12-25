import assert from 'node:assert/strict';
import test from 'node:test';
import * as quiz from '../src/quiz.js';
import { restore } from '../src/backend.js';
import { WORDS, newList } from './helpers.js';

function play(list, mode, clean = () => true, limit = 500) {
  const order = [];
  for (let word; order.length < limit && ({ word } = quiz.current(list, mode)).word;) {
    order.push(word.text);
    quiz.upcoming(list, mode);
    clean(word.text) ? quiz.answer(list, mode, true) : quiz.giveUp(list, mode);
  }
  return order;
}
const find = (list, text) => list.words.find(w => w.text === text);
const flag = (list, text, level) => quiz.setFlag(list, find(list, text).id, level);
const times = (order, text) => order.filter(t => t === text).length;

test('a clean run finishes every word once', () => assert.deepEqual(play(newList(), 'standard').sort(), WORDS));

test('a refresh cannot skip a word', () => {
  const list = newList();
  assert.equal(new Set(Array.from({ length: 20 }, () => quiz.current(list, 'standard').word.text)).size, 1);
});

for (const how of ['give up', 'retry']) {
  test(`a missed word returns later and needs two clean tries (${how})`, () => {
    const list = newList();
    const missed = quiz.current(list, 'standard').word.text;
    if (how === 'give up') quiz.giveUp(list, 'standard');
    else {
      quiz.answer(list, 'standard', false);
      assert.equal(quiz.current(list, 'standard').misses, 1);
      quiz.answer(list, 'standard', true);
    }
    const order = play(list, 'standard');
    assert.equal(order.indexOf(missed), quiz.SOON);
    assert.equal(times(order, missed), 2);
  });
}

test('override undoes only the last miss', () => {
  const list = newList();
  const first = quiz.current(list, 'standard').word.text;
  assert.equal(quiz.override(list, 'standard'), null);
  quiz.answer(list, 'standard', false);
  assert.equal(quiz.override(list, 'standard').text, first);
  const second = quiz.current(list, 'standard').word.text;
  quiz.answer(list, 'standard', false);
  quiz.answer(list, 'standard', false);
  quiz.override(list, 'standard');
  assert.deepEqual(quiz.covered(list, 'standard').map(w => w.text), [first]);
  assert.ok(play(list, 'standard').includes(second));
});

test('a full run never repeats', () => {
  const list = newList();
  flag(list, 'apple', 2);
  assert.deepEqual(play(list, 'full', () => false).sort(), WORDS);
});

for (const [level, count] of [[1, 2], [2, 3]]) {
  test(`flag ${level} gives extra practice`, () => {
    const list = newList();
    flag(list, 'castle', level);
    const order = play(list, 'standard');
    assert.equal(times(order, 'castle'), count);
    assert.equal(order.length, WORDS.length + count - 1);
  });
}

test('flagging a finished word brings it back', () => {
  const list = newList();
  play(list, 'standard');
  flag(list, 'castle', 2);
  assert.deepEqual(play(list, 'standard'), ['castle', 'castle']);
  flag(list, 'apple', 1);
  flag(list, 'apple', 0);
  assert.deepEqual(play(list, 'standard'), []);
});

test('every miss turns the word red, and override restores the flag it had', () => {
  const list = newList();
  for (const before of [0, 1]) {
    const { text } = quiz.current(list, 'standard').word;
    if (before) flag(list, text, before);
    quiz.answer(list, 'standard', false);
    assert.equal(find(list, text).flag, 2);
    quiz.override(list, 'standard');
    assert.equal(find(list, text).flag, before);
  }
  const { text } = quiz.current(list, 'standard').word;
  quiz.answer(list, 'standard', false);
  flag(list, text, 0);
  quiz.answer(list, 'standard', false);
  assert.equal(find(list, text).flag, 2);
});

test('override keeps a flag chosen by hand', () => {
  const list = newList();
  const { text } = quiz.current(list, 'standard').word;
  quiz.answer(list, 'standard', false);
  flag(list, text, 1);
  quiz.override(list, 'standard');
  assert.equal(find(list, text).flag, 1);
});

test('clearing the flag stops a missed word coming back', () => {
  const list = newList();
  const missed = quiz.giveUp(list, 'standard').text;
  flag(list, missed, 0);
  assert.ok(!play(list, 'standard').includes(missed));
});

test('a miss in another mode brings the word back in standard', () => {
  const list = newList();
  play(list, 'standard');
  const missed = quiz.giveUp(list, 'full').text;
  assert.deepEqual(play(list, 'standard'), [missed, missed]);
});

test('asks about a flag after enough clean tries', () => {
  const list = newList();
  flag(list, 'castle', 2);
  const { id } = find(list, 'castle');
  const asks = Array.from({ length: quiz.STREAK }, () => { play(list, 'red', undefined, 1); return quiz.askAboutFlag(list, id).streak; });
  assert.deepEqual(asks, [null, null, 3]);
  quiz.setFlag(list, id, 2); // keep it
  assert.equal(quiz.askAboutFlag(list, id).streak, null);
  assert.equal(quiz.current(list, 'red').word, null);
});

test('flagged modes only use flagged words', () => {
  const list = newList();
  flag(list, 'apple', 1);
  flag(list, 'castle', 2);
  assert.deepEqual(new Set(play(list, 'red')), new Set(['castle']));
  assert.deepEqual(new Set(play(list, 'flagged')), new Set(['apple', 'castle']));
  assert.equal(quiz.counts(list, 'standard').answered, 0);
});

for (const clean of [true, false]) {
  test(`endless reaches every word first (${clean ? 'all right' : 'all missed'})`, () => {
    const list = newList();
    const order = play(list, 'endless', () => clean, 2 * WORDS.length);
    assert.equal(new Set(order).size, WORDS.length);
    assert.ok(order.every((w, i) => w !== order[i + 1]));
    const { answered, reached } = quiz.counts(list, 'endless');
    assert.deepEqual([answered, reached], [16, 8]);
  });
  for (const size of [1, 2, 3]) {
    test(`endless works with ${size} words (${clean ? 'all right' : 'all missed'})`, () => {
      const order = play(newList(WORDS.slice(0, size)), 'endless', () => clean, 60);
      assert.equal(order.length, 60);
      assert.equal(new Set(order).size, size);
    });
  }
}

test('endless keeps cycling and favours flags', () => {
  const list = newList();
  flag(list, 'castle', 2);
  const order = play(list, 'endless', undefined, 2000);
  assert.ok(WORDS.every(w => times(order, w) > 100));
  assert.ok(times(order, 'castle') > 1.2 * (2000 - times(order, 'castle')) / (WORDS.length - 1));
});

test('the next words are known in advance', () => {
  const list = newList();
  for (let i = 0; i < WORDS.length - 1; i++) {
    quiz.current(list, 'standard');
    const [next] = quiz.upcoming(list, 'standard');
    quiz.answer(list, 'standard', true);
    assert.equal(quiz.current(list, 'standard').word.text, next);
  }
});

test('deleting the word on screen moves on', () => {
  const list = newList();
  const { id } = quiz.current(list, 'standard').word;
  quiz.removeWord(list, id);
  assert.equal(play(list, 'standard').length, WORDS.length - 1);
});

test('a restored backup carries on where it left off', () => {
  const list = newList();
  play(list, 'standard', w => w !== 'castle', 5);
  quiz.current(list, 'standard');
  const db = { nextId: 100, lists: [] };
  restore(db, JSON.parse(JSON.stringify({ app: 'study-bee', lists: [list] })));
  const copy = db.lists[0];
  for (const f of [quiz.counts, quiz.covered]) {
    const plain = l => JSON.stringify(f(l, 'standard')).replace(/"id":\d+/g, '');
    assert.equal(plain(copy), plain(list));
  }
  assert.equal(quiz.current(copy, 'standard').word.text, quiz.current(list, 'standard').word.text);
  assert.ok(new Set(copy.words.map(w => w.id)).size === WORDS.length && copy.words.every(w => w.id >= 100));
});

test('a restored file cannot smuggle anything in', () => {
  assert.throws(() => restore({ nextId: 1, lists: [] }, { hello: 1 }));
  assert.throws(() => restore({ nextId: 1, lists: [] }, null));
  const db = { nextId: 1, lists: [] };
  restore(db, { app: 'study-bee', lists: [{ name: 'x', words: [{ id: 1, text: '<img src=x>' }, { id: 2, text: 'cat', flag: 99 }], runs: { evil: {} } }] });
  assert.deepEqual(db.lists[0].words, [{ id: 1, text: 'cat', flag: 2, streak: 0 }]);
  assert.deepEqual(db.lists[0].runs, {});
});
