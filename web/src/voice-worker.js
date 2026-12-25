/** Runs the Kokoro voice on this device. One job in, one WAV out. */
import * as ort from './lib/ort/ort.wasm.min.mjs';
import { LEAD_IN, afterLeadIn, splitAround, tidy } from './speech.js';

ort.env.wasm.wasmPaths = new URL('./lib/ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1; // more needs response headers that GitHub Pages can't send
const MODEL = 'models/kokoro-82m-v1.0-q8.onnx';
const MODEL_SIZE = 92361116; // GitHub Pages compresses it on the way, so content-length can't be used for progress
const MODEL_CACHE = 'study-bee-voice-1';

let voice;

/** Fetch the big model once, reporting progress, and keep it for later visits. */
async function download(url) {
  const store = await caches.open(MODEL_CACHE).catch(() => null);
  const saved = await store?.match(url);
  if (saved) return saved.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const parts = [];
  let size = 0, told = 0;
  for (const reader = res.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    if (size / MODEL_SIZE - told >= 0.01) postMessage({ loading: told = Math.min(1, size / MODEL_SIZE) });
  }
  const blob = new Blob(parts);
  await store?.put(url, new Response(blob)).catch(() => {});
  return blob.arrayBuffer();
}

async function load() {
  postMessage({ loading: 0 });
  const get = async url => { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`); return r; };
  const [model, style, tokenizer, engine] = await Promise.all([
    download(MODEL), get('models/af_heart.bin').then(r => r.arrayBuffer()), get('models/tokenizer.json').then(r => r.json()),
    get('lib/ort/ort-wasm-simd-threaded.wasm').then(r => r.arrayBuffer())]);
  ort.env.wasm.wasmBinary = engine;
  return { session: await ort.InferenceSession.create(new Uint8Array(model)), style: new Float32Array(style), vocab: tokenizer.model.vocab };
}

async function speak(phonemes, speed) {
  const { session, style, vocab } = await (voice ??= load().catch(e => { voice = null; throw e; }));
  const ids = [...phonemes].map(c => vocab[c]).filter(id => id !== undefined).slice(0, 505);
  const out = await session.run({
    input_ids: new ort.Tensor('int64', BigInt64Array.from([0, ...ids, 0], BigInt), [1, ids.length + 2]),
    style: new ort.Tensor('float32', style.slice(ids.length * 256, (ids.length + 1) * 256), [1, 256]),
    speed: new ort.Tensor('float32', [speed], [1]),
  });
  return out[session.outputNames[0]].data;
}

/** Phonemes for ordinary text, from eSpeak. Punctuation is kept because it shapes the reading. */
async function guess(text) {
  const { phonemize } = await import('./lib/phonemizer.js');
  const parts = text.split(/(\s*[;:,.!?¡¿—…"«»“”()]+\s*)/);
  const said = await Promise.all(parts.map(async (p, i) => (i % 2 || !/[\p{L}\p{N}]/u.test(p) ? p : (await phonemize(p.trim(), 'en-us')).join(' '))));
  return said.join('').trim();
}

/** The voice adds a stray "uh" before a word said on its own, so have it say a phrase and keep the word. */
async function sayWord(phonemes) {
  for (const speed of [0.85, 0.8, 0.9]) {
    const word = afterLeadIn(await speak(`${LEAD_IN}${phonemes}.`, speed));
    if (word) return tidy(word);
  }
  return tidy(await speak(phonemes, 0.85));
}

async function saySentence(sentence, word, phonemes) {
  const parts = await Promise.all(splitAround(sentence, word).map(([text, isWord]) => (isWord ? phonemes : guess(text))));
  return tidy(await speak(parts.filter(Boolean).join(' ').replace(/\s+([,;.:!?])/g, '$1'), 0.95));
}

onmessage = async ({ data: { word, phonemes, sentence } }) => {
  try {
    phonemes ??= await guess(word);
    const wav = sentence ? await saySentence(sentence, word, phonemes) : await sayWord(phonemes);
    postMessage({ wav }, [wav]);
  } catch (e) {
    postMessage({ error: String(e?.message ?? e) });
  }
};
