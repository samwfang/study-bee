/** Spoken words and sentences, made one at a time in a worker and kept for next time. */
import { cached, keep } from './store.js';

const VERSION = 1; // raise to make every clip again
const clips = new Map(); // key -> { promise, resolve, reject, job, priority }
let queue = [];
let worker = null;
let working = null;

export const progress = { loading: null, onchange() {} }; // loading: 0 to 1 while the voice downloads

function start() {
  worker = new Worker('voice-worker.js', { type: 'module' });
  worker.onmessage = ({ data }) => {
    if ('loading' in data) { progress.loading = data.loading; return progress.onchange(); }
    if (data.wav) finish(null, data.wav);
    else finish(new Error(data.error));
  };
  worker.onerror = e => { e.preventDefault?.(); worker.terminate(); worker = null; finish(new Error(e.message || 'worker failed')); };
}

function finish(error, wav) {
  const clip = working;
  working = null;
  progress.loading = null;
  progress.onchange();
  if (error) {
    console.error('voice', error);
    clips.delete(clip.key);
    clip.reject(new Error("Couldn't load the voice. Check your connection and try again."));
  } else {
    keep('clips', clip.key, wav);
    clip.resolve(toUrl(wav));
  }
  next();
}

const toUrl = wav => URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));

function next() {
  if (working || !queue.length) return;
  working = queue.reduce((a, b) => (b.priority < a.priority ? b : a));
  queue = queue.filter(c => c !== working);
  if (!worker) start();
  worker.postMessage(working.job);
}

/** A URL for the clip. Priority 0 is wanted now; higher numbers wait. Asking again can only move a clip forward. */
export function clip(name, job, priority) {
  const key = `${VERSION} ${name}`;
  let entry = clips.get(key);
  if (entry) {
    entry.priority = Math.min(entry.priority, priority);
    return entry.promise;
  }
  entry = { key, job, priority };
  entry.promise = new Promise((resolve, reject) => Object.assign(entry, { resolve, reject }));
  entry.promise.catch(() => {});
  clips.set(key, entry);
  cached('clips', key).then(wav => {
    if (wav) return entry.resolve(toUrl(wav));
    queue.push(entry);
    next();
  });
  return entry.promise;
}

/** Forget work that was only being done in advance, e.g. after leaving the quiz. */
export function dropWaiting() {
  for (const c of queue) if (c.priority > 0) { clips.delete(c.key); c.reject(new Error('no longer needed')); }
  queue = queue.filter(c => c.priority === 0);
}
