/**
 * Hears spelled letters on this device, with Vosk. Nothing said leaves the browser.
 *
 * quick   the small model: letters appear as they are said
 * better  the small model still shows letters live, while a larger one, too slow to be live on every device,
 *         listens alongside and corrects them
 */
const GRAMMAR = JSON.stringify([...'abcdefghijklmnopqrstuvwxyz', 'double', '[unk]']);
const MODELS = { quick: 'models/vosk-small-en-us-0.15.tar.gz', better: 'models/vosk-lgraph-en-us-0.22.tar.gz' };
const CATCH_UP = 5; // pieces of audio (0.1 s each) past a letter before the larger model's version of it is trusted
const models = {};  // name -> promise of a loaded model

let library;
function loadLibrary() {
  return library ??= new Promise((ok, fail) => {
    const script = document.createElement('script');
    Object.assign(script, { src: 'lib/vosk.js', onload: ok, onerror: () => { script.remove(); library = null; fail(new Error('script')); } });
    document.head.append(script);
  });
}

function load(name) {
  return models[name] ??= loadLibrary()
    .then(() => window.Vosk.createModel(new URL(MODELS[name], document.baseURI).href, -1))
    .catch(e => {
      console.error('ear', name, e);
      delete models[name];
      throw new Error("Couldn't load the listening model. Check your connection and try again.");
    });
}

/** The student's choice of model. */
export const listening = {
  get choice() { return localStorage.getItem('listening') === 'better' ? 'better' : 'quick'; },
  /** Save the choice; resolves once it is downloaded and ready. */
  async choose(name) {
    localStorage.setItem('listening', name);
    if (name === 'better') return load('better');
    const unused = models.better;
    delete models.better;
    (await unused?.catch(() => null))?.terminate(); // it holds a few hundred MB
  },
};

export function lettersFrom(heard) {
  let out = '', times = 1;
  for (const token of heard.split(/\s+/)) {
    if (token === 'double') times = 2;
    else if (token.length === 1) { out += token.repeat(times); times = 1; }
  }
  return out;
}

/** One model following one stretch of speech. Audio waits here, not in the model's worker, so it can be dropped. */
export class Listener {
  letters = '';
  heard = 0; // pieces of audio dealt with
  #settled = '';
  #waiting = [];
  #sent = []; // what the model is working on; it answers each piece exactly once, in order

  constructor(model, onheard) {
    this.onheard = onheard;
    this.rec = new model.KaldiRecognizer(16000, GRAMMAR);
    this.rec.on('result', m => this.#reply(m.result.text, true));
    this.rec.on('partialresult', m => this.#reply(m.result.partial, false));
  }

  hear(samples) { this.#waiting.push(samples); this.#pump(); }
  finish() { this.hear(null); }

  #pump() {
    while (this.#waiting.length && this.#sent.length < 3) {
      const samples = this.#waiting.shift();
      this.#sent.push(samples);
      if (samples) this.rec.acceptWaveformFloat(samples, 16000);
      else this.rec.retrieveFinalResult();
    }
  }

  #reply(text, settled) {
    if (this.closed) return;
    const last = this.#sent.shift() === null;
    this.heard++;
    this.letters = lettersFrom(`${this.#settled} ${text}`);
    if (settled) this.#settled += ' ' + text;
    this.onheard(last);
    if (last) this.#settled = this.letters = '';
    this.#pump();
  }

  close() {
    this.closed = true;
    this.#waiting = [];
    this.rec.remove();
  }
}

/** Turns one stream of speech into letters, replying { n, letters, end } as each piece of audio is heard. */
export class Ear {
  #quick = null;
  #better = null;

  constructor(onreply) { this.onreply = onreply; }

  /** How long to wait for the last letters. A slow device gets the quick model's version instead. */
  get patience() { return this.#better ? 4000 : 1500; }

  async open() {
    this.models = { quick: await load('quick') };
    // The larger model joins in when it's ready, so nobody waits for it.
    if (listening.choice === 'better') load('better').then(model => { this.models.better = model; }, () => {});
  }

  /** Begin stretch n; what was said before no longer matters. */
  start(n) {
    this.close();
    let checked = '', covers = 0; // the larger model's letters, and how many of the quick model's they replace
    let before = '', changed = 0; // when the quick model last changed its mind
    let ended = 0;
    const quick = new Listener(this.models.quick, last => {
      if (quick.letters !== before) { before = quick.letters; changed = quick.heard; }
      update(last);
    });
    const better = this.models.better && new Listener(this.models.better, last => update(last));
    const update = last => {
      if (last) ended++;
      const end = ended === (better ? 2 : 1);
      if (better?.letters && (end || better.heard >= changed + CATCH_UP)) { checked = better.letters; covers = before.length; }
      this.onreply({ n, letters: checked + before.slice(covers), end });
      if (end) { checked = before = ''; covers = ended = 0; }
    };
    this.#quick = quick;
    this.#better = better ?? null;
  }

  hear(pcm) {
    const samples = Float32Array.from(new Int16Array(pcm), v => v / 32768);
    this.#quick?.hear(samples);
    this.#better?.hear(samples);
  }

  /** Ask for the last letters. */
  finish() {
    this.#quick?.finish();
    this.#better?.finish();
  }

  close() {
    this.#quick?.close();
    this.#better?.close();
    this.#quick = this.#better = null;
  }
}
