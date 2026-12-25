/** Pull a word list out of a photo or PDF, on this device. The result is always reviewed before saving. */
import { known, loadDictionaries, normalise } from './words.js';

export const WORD = /^\p{L}+(?:['’ -]\p{L}+)*$/u;
const NUMBER = /^\(?\d{1,4}(?:[.):]\s*|\s+)|(?<=\s)\(?\d{1,4}[.)]\s*/;
const MAX_PAGES = 30;
const EDGES = /^[ \t.,;:!?*•·▪●○◦☐□✓–—\-_"“”()[\]]+|[ \t.,;:!?*•·▪●○◦☐□✓–—\-_"“”()[\]]+$/g;
const clean = s => s.replace(EDGES, '').replaceAll('’', "'");

/** Split text into { words, unsure, skipped }. Nothing is dropped silently. */
export function pickWords(pieces) {
  const words = new Map(), skipped = new Set();
  for (const piece of pieces) {
    for (let part of piece.split(NUMBER)) {
      part = part.trim();
      if (!/\p{L}/u.test(part)) continue;
      const m = part.match(/^(.+?)(?:\s+[-–—=]\s+|\s*:\s*|\s*[–—=]\s*|\t|\s*\()(.*)$/);
      if (m) { // "word - meaning", or "Week 1: word, word"
        part = m[2].includes(',') && m[1].split(/\s+/).length <= 3 && part.includes(':') ? m[2] : m[1];
        if (!m[2].trim() && piece.includes(':')) { skipped.add(piece); continue; } // a heading such as "Words:"
      }
      const items = part.split(/[,;/]/).map(clean).filter(Boolean);
      if (items.some(i => i.split(/\s+/).length > 3)) { skipped.add(part); continue; }
      for (const item of items) {
        if (WORD.test(item) && (!item.includes(' ') || known(item)) && item.length > 1) {
          const word = normalise(item);
          if (!words.has(word.toLowerCase())) words.set(word.toLowerCase(), word);
        } else skipped.add(item);
      }
    }
  }
  const found = [...words.values()];
  return { words: found, unsure: found.filter(w => !known(w)), skipped: [...skipped] };
}

/** Join pieces of text into phrases, breaking at line ends and at column-sized gaps. */
export function joinPieces(items) {
  const out = [];
  let last = null;
  const sorted = items.filter(i => i.text.trim()).sort((a, b) => Math.round(a.bottom / 4) - Math.round(b.bottom / 4) || a.x0 - b.x0);
  for (const i of sorted) {
    const gap = last && i.x0 - last.x1;
    if (last && Math.abs(i.bottom - last.bottom) < i.size / 2 && gap > -i.size * 0.3 && gap < i.size * 0.8) {
      const spaced = gap > i.size * 0.15 || /\s$/.test(last.text) || /^\s/.test(i.text);
      out[out.length - 1] = out.at(-1).trimEnd() + (spaced ? ' ' : '') + i.text.trimStart();
    } else out.push(i.text.trim());
    last = i;
  }
  return out.map(s => s.trim());
}

async function fromPdf(data, readImage) {
  const pdfjs = await import('./lib/pdf/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdfjs.getDocument({ data, isEvalSupported: false });
  const pdf = await task.promise;
  const pieces = [];
  for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n++) {
    const page = await pdf.getPage(n);
    const top = page.getViewport({ scale: 1 }).height;
    const found = joinPieces((await page.getTextContent()).items.map(({ str, transform, width }) => {
      const size = Math.hypot(transform[2], transform[3]);
      return { text: str, x0: transform[4], x1: transform[4] + width, bottom: top - transform[5], size };
    }));
    if (found.length) { pieces.push(...found); continue; }
    const viewport = page.getViewport({ scale: 200 / 72 }); // a scan: no text layer, so read the picture
    const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
    await page.render({ canvas, viewport }).promise;
    pieces.push(...await readImage(await createImageBitmap(canvas)));
  }
  await task.destroy();
  return pieces;
}

async function openImage(file) {
  try {
    return await createImageBitmap(file);
  } catch { // only Safari opens iPhone's HEIC photos by itself
    const { heicTo } = await import('./lib/heic-to.js');
    return createImageBitmap(await heicTo({ blob: file, type: 'image/jpeg', quality: 0.95 }));
  }
}

export async function readFile(file) {
  let worker;
  const readImage = bitmap => new Promise((ok, fail) => {
    worker ??= new Worker('ocr-worker.js', { type: 'module' });
    worker.onmessage = ({ data }) => (data.lines ? ok(data.lines) : fail(new Error(data.error)));
    worker.onerror = e => fail(new Error(e.message));
    worker.postMessage(bitmap, [bitmap]);
  });
  await loadDictionaries();
  try {
    const head = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer());
    return pickWords(head.includes('%PDF-') ? await fromPdf(new Uint8Array(await file.arrayBuffer()), readImage)
      : await readImage(await openImage(file)));
  } catch (e) {
    console.error('import', e);
    throw new Error("Couldn't read that file. Try a PDF, JPG or PNG.");
  } finally {
    worker?.terminate();
  }
}
