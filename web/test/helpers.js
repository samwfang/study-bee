import { useDictionaries } from '../src/words.js';

export const WORDS = ['apple', 'bridge', 'castle', 'dragon', 'engine', 'forest', 'garden', 'hammer'];
export const newList = (words = WORDS) => ({ id: 1, name: 'test', words: words.map((text, i) => ({ id: i + 2, text, flag: 0, streak: 0 })), runs: {} });

/** A few dictionary entries, so these tests don't need the built data. */
export function smallDictionary() {
  const n = ['bouquet', 'mouse', 'run', 'runner', 'happiness', 'cat', 'category', 'child', 'cook', 'chef', 'ice_cream', 'dog', 'vex', 'apple', 'rhythm', 'castle'];
  const lines = [...n.map(w => `${w}\tn`), 'run\tnv', 'happy\ta', 'france\tn!', 'paris\tn!', 'well-known\ta'];
  useDictionaries(lines.join('\n'), 'bouquet\tbukˈA\nnecessary\tnˈɛsəsˌɛɹi', { n: { mice: ['mouse'], children: ['child'] }, v: { ran: ['run'] }, a: {}, r: {} });
}
