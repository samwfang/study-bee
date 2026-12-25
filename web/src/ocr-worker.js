/** Reads printed text from a picture with the PP-OCR models. One bitmap in, lines of text out. */
import * as ort from './lib/ort/ort.wasm.min.mjs';
import { findBoxes } from './boxes.js';

ort.env.wasm.wasmPaths = new URL('./lib/ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
const MAX_SIDE = 2000, MIN_SIDE = 736, LINE = 48;
let loading;

async function load() {
  const [finder, reader, letters] = await Promise.all([
    ort.InferenceSession.create('models/ocr-find.onnx'), ort.InferenceSession.create('models/ocr-read.onnx'),
    fetch('models/ocr-letters.json').then(r => r.json())]);
  return { finder, reader, letters: ['', ...letters, ' '] };
}

function draw(width, height, paint) {
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  paint(context);
  return context;
}

/** Blue, green and red planes from -1 to 1, as the models expect. */
function toTensor(context, padTo = 0) {
  const { width, height } = context.canvas;
  const { data } = context.getImageData(0, 0, width, height);
  const across = Math.max(width, padTo), plane = across * height;
  const out = new Float32Array(3 * plane);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) out[c * plane + y * across + x] = data[(y * width + x) * 4 + 2 - c] / 127.5 - 1;
    }
  }
  return new ort.Tensor('float32', out, [1, 3, height, across]);
}

const run = async (session, input) => (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]];

async function readLine(picture, box, { reader, letters }) {
  let { w, h, ux, uy } = box;
  if (h >= w * 1.5) [w, h, ux, uy] = [h, w, -uy, ux]; // text running down the page
  const width = Math.max(8, Math.ceil(LINE * w / h));
  const line = draw(width, LINE, c => {
    const s = LINE / h;
    c.setTransform(ux * s, -uy * s, uy * s, ux * s, width / 2 - (box.x * ux + box.y * uy) * s, LINE / 2 - (box.y * ux - box.x * uy) * s);
    c.drawImage(picture, 0, 0);
  });
  const { data, dims: [, steps, classes] } = await run(reader, toTensor(line, 320));
  let text = '', sure = 0, count = 0, last = 0;
  for (let t = 0; t < steps; t++) {
    let best = 0;
    for (let k = 1, at = t * classes; k < classes; k++) if (data[at + k] > data[at + best]) best = k;
    if (best && best !== last) { text += letters[best]; sure += data[t * classes + best]; count++; }
    last = best;
  }
  return count && sure / count >= 0.5 ? text.trim() : '';
}

onmessage = async ({ data: bitmap }) => {
  try {
    const models = await (loading ??= load());
    const shrink = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const W = Math.round(bitmap.width * shrink), H = Math.round(bitmap.height * shrink);
    const picture = draw(W, H, c => c.drawImage(bitmap, 0, 0, W, H)).canvas;
    const grow = Math.max(1, MIN_SIDE / Math.min(W, H));
    const [w, h] = [W, H].map(v => Math.max(32, Math.round(v * grow / 32) * 32));
    const { data } = await run(models.finder, toTensor(draw(w, h, c => c.drawImage(picture, 0, 0, w, h))));
    const lines = [];
    for (const b of findBoxes(data, w, h)) {
      const sx = W / w, sy = H / h; // near enough equal that angles survive
      lines.push(await readLine(picture, { ...b, x: b.x * sx, y: b.y * sy, w: b.w * sx, h: b.h * sy }, models));
    }
    postMessage({ lines: lines.filter(Boolean) });
  } catch (e) {
    postMessage({ error: String(e?.message ?? e) });
  }
};
