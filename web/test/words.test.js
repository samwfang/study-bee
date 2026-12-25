import assert from 'node:assert/strict';
import test from 'node:test';
import { Ear, lettersFrom } from '../src/ear.js';
import { findBoxes } from '../src/boxes.js';
import { joinPieces, pickWords } from '../src/importer.js';
import { pickPhonetics, readFreeDictionary } from '../src/lookup.js';
import { fromIpa } from '../src/phonetics.js';
import { RATE, afterLeadIn, splitAround, tidy } from '../src/speech.js';
import { BLANK, fold, hide, normalise } from '../src/words.js';
import { smallDictionary } from './helpers.js';

smallDictionary();

for (const [word, sentence] of [
  ['bouquet', 'I received two bouquets.'], ['mouse', 'Three mice ran.'], ['run', 'The runner kept running.'],
  ['happy', 'Happiness is a warm puppy.'], ['rhythm', 'A rhythmic beat.'], ['café', 'The Cafe was shut.'],
  ['ice cream', 'Ice cream and creams.'], ['flower', 'A wildflower in a flowerpot.'],
  ['chrysanthemum', 'of the genus Chrysanthemum'], ['child', "The child's toy"],
]) {
  test(`hints hide "${word}"`, () => {
    const out = hide(sentence, word).toLowerCase();
    assert.ok(out.includes(BLANK));
    for (const leak of [word.slice(0, 4), fold(word).slice(0, 4), 'mice', 'running', 'cream']) assert.ok(!out.includes(leak), out);
  });
}
test('hints leave other words alone', () =>
  assert.equal(hide('The cat sat on a category of mats.', 'cat'), 'The _____ sat on a category of mats.'));

test('phonetics', () => {
  assert.equal(fromIpa('/kɹɪˈsænθəməm/'), 'kɹɪsˈænθəməm');
  assert.equal(fromIpa('/boʊˈkeɪ/'), 'bOkˈA');
  assert.equal(fromIpa('/-keɪ/'), null);
  assert.equal(fromIpa('/ǃa/'), null);
});

test('American phonetics win', () => {
  const free = { url: 'u', ipa: [{ accent: null, ipa: '/ˈnɛsəsɹɪ/' }, { accent: 'uk', ipa: '/uk/' }, { accent: 'us', ipa: '/ˈnɛsəˌsɛɹi/' }] };
  assert.equal(pickPhonetics('necessary', free).ipa, '/ˈnɛsəˌsɛɹi/');
  free.ipa.pop();
  assert.ok(pickPhonetics('necessary', free).url.endsWith('cmudict'));
  assert.equal(pickPhonetics('zzxq', { ipa: [], url: null }).phonemes, null);
});

test('the dictionary definition is used word for word', () => {
  const got = readFreeDictionary([{ phonetics: [], sourceUrls: ['s'], meanings: [
    { partOfSpeech: 'noun', definitions: [{ definition: 'A bunch of flowers.', example: 'He gave her a bouquet of roses.' }] }] }], 'bouquet');
  assert.deepEqual([got.definition, got.sentence, got.url], ['noun: A bunch of flowers.', 'He gave her a bouquet of roses.', 's']);
});

test('spoken letters', () => assert.equal(lettersFrom(' [unk] b double o  k r z'), 'bookrz'));

test('import formats', () => {
  const got = pickWords(['Spelling Words Week Three', '1. Bouquet', '2) rhythm 3) VEX', 'chef - a cook', '• ice cream',
    'Week 1: cat, dog', 'recieve', 'well-known', 'I', 'Words:', 'France']);
  assert.deepEqual(got.words, ['bouquet', 'rhythm', 'vex', 'chef', 'ice cream', 'cat', 'dog', 'recieve', 'well-known', 'France']);
  assert.ok(got.unsure.includes('recieve'));
  assert.ok(got.skipped.includes('Spelling Words Week Three') && got.skipped.includes('Words:'));
});

test('capitals are kept only for names', () => assert.deepEqual(['APPLE', 'Apple', 'PARIS'].map(normalise), ['apple', 'apple', 'Paris']));

test('PDF text joins into phrases but not across columns', () => {
  const at = (text, x0, x1, bottom) => ({ text, x0, x1, bottom, size: 12 });
  assert.deepEqual(joinPieces([at('ice', 10, 25, 20), at('cream', 28, 60, 20), at('rhy', 200, 220, 20), at('thm', 220, 240, 20), at('cat', 10, 25, 40)]),
    ['ice cream', 'rhythm', 'cat']);
});

test('finds slanted lines of text in reading order', () => {
  const W = 200, H = 120, map = new Float32Array(W * H);
  for (const [x0, y0] of [[110, 20], [10, 20], [10, 70]]) {
    for (let u = 0; u < 60; u++) for (let v = 0; v < 10; v++) map[Math.round(y0 + v + u * 0.1) * W + Math.round(x0 + u)] = 0.9;
  }
  const boxes = findBoxes(map, W, H);
  assert.deepEqual(boxes.map(b => [Math.round(b.x / 50), Math.round(b.y / 50)]), [[1, 1], [3, 1], [1, 2]]);
  assert.ok(boxes.every(b => Math.abs(b.uy / b.ux - 0.1) < 0.04 && b.w > 60 && b.h > 10));
});

test('the lead-in is cut at the right pause', () => {
  const part = (seconds, level) => new Float32Array(Math.round(RATE * seconds)).fill(level);
  const join = (...parts) => Float32Array.from(parts.flatMap(p => [...p]));
  const audio = join(part(.85, .5), part(.18, 0), part(.3, .5), part(.05, 0), part(.3, .5), part(.4, 0), part(.02, .5));
  assert.ok(Math.abs(afterLeadIn(audio).length / RATE - 1.13) < 0.03);
  assert.equal(afterLeadIn(part(2, .5)), null);
  const wav = new DataView(tidy(part(.5, .5)));
  assert.equal(wav.getUint32(40, true), wav.byteLength - 44);
  assert.throws(() => tidy(part(1, 0)));
});

test('a sentence is split around the word', () =>
  assert.deepEqual(splitAround('Cat, category, cat.', 'cat'), [['', false], ['Cat', true], [', category, ', false], ['cat', true], ['.', false]]));

/** A stand-in for Vosk: each recognizer replies only when told to. */
function fakeModel() {
  const recs = [];
  return {
    recs,
    KaldiRecognizer: class {
      on = (event, fn) => { (this.fns ??= {})[event] = fn; };
      asked = 0;
      acceptWaveformFloat() { this.asked++; }
      retrieveFinalResult() { this.asked++; }
      remove() {}
      say(partial) { this.fns.partialresult({ result: { partial } }); }
      settle(text) { this.fns.result({ result: { text } }); }
      constructor() { recs.push(this); }
    },
  };
}
const PIECE = new Int16Array(1600).buffer;

test('the larger model corrects the quick one without losing newer letters', () => {
  const replies = [], ear = new Ear(r => replies.push(r));
  const quick = fakeModel(), better = fakeModel();
  ear.models = { quick, better };
  ear.start(1);
  const say = (rec, text) => rec.say(text);
  ear.hear(PIECE); say(quick.recs[0], 'b h');
  assert.equal(replies.at(-1).letters, 'bh'); // live, before the larger model has caught up
  for (let i = 0; i < 7; i++) { ear.hear(PIECE); say(quick.recs[0], 'b h'); say(better.recs[0], 'b e h'); }
  assert.equal(replies.at(-1).letters, 'beh');
  ear.hear(PIECE); say(quick.recs[0], 'b h o');
  assert.equal(replies.at(-1).letters, 'beho');
  ear.finish();
  quick.recs[0].settle('b h o');
  assert.equal(replies.at(-1).end, false); // still waiting for the larger model
  say(better.recs[0], 'b e h'); say(better.recs[0], 'b e h'); better.recs[0].settle('b e h o');
  assert.deepEqual(replies.at(-1), { n: 1, letters: 'beho', end: true });
});

test('a slow model is never sent more than it can chew, and old audio is dropped', () => {
  const ear = new Ear(() => {}), quick = fakeModel();
  ear.models = { quick };
  ear.start(1);
  for (let i = 0; i < 50; i++) ear.hear(PIECE);
  assert.equal(quick.recs[0].asked, 3);
  ear.start(2);
  quick.recs[0].say('x'); // a late answer for the previous word
  assert.equal(quick.recs[0].asked, 3);
});
