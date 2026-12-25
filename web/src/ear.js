/** Hears spelled letters on this device, with Vosk. Nothing said leaves the browser. */
const GRAMMAR = JSON.stringify([...'abcdefghijklmnopqrstuvwxyz', 'double', '[unk]']);
const MODEL = 'models/vosk-small-en-us-0.15.tar.gz';
let model;

function load() {
  return model ??= new Promise((ok, fail) => {
    if (window.Vosk) return ok();
    const script = document.createElement('script');
    Object.assign(script, { src: 'lib/vosk.js', onload: ok, onerror: () => { script.remove(); fail(new Error('script')); } });
    document.head.append(script);
  }).then(() => window.Vosk.createModel(new URL(MODEL, document.baseURI).href, -1)).catch(e => {
    console.error('ear', e);
    model = null;
    throw new Error("Couldn't load the listening model. Check your connection and try again.");
  });
}

export function lettersFrom(heard) {
  let out = '', times = 1;
  for (const token of heard.split(/\s+/)) {
    if (token === 'double') times = 2;
    else if (token.length === 1) { out += token.repeat(times); times = 1; }
  }
  return out;
}

/** Turns one stream of speech into letters, replying { n, letters, end } as each piece of audio is heard. */
export class Ear {
  #stretch = null;

  constructor(onreply) { this.onreply = onreply; }

  async open() { this.model = await load(); }

  /** Begin stretch n; what was said before no longer matters. */
  start(n) {
    this.close();
    const rec = new this.model.KaldiRecognizer(16000, GRAMMAR);
    const s = this.#stretch = { rec, settled: '', sent: 0, heard: 0, last: 0 };
    // Every piece sent gets exactly one reply, in order, which is how the final one is recognised.
    const reply = (text, settled) => {
      if (s !== this.#stretch) return;
      const letters = lettersFrom(`${s.settled} ${text}`);
      if (settled) s.settled += ' ' + text;
      const end = ++s.heard === s.last;
      if (end) s.settled = '';
      this.onreply({ n, letters, end });
    };
    rec.on('result', m => reply(m.result.text, true));
    rec.on('partialresult', m => reply(m.result.partial, false));
  }

  hear(pcm) {
    if (!this.#stretch) return;
    this.#stretch.sent++;
    this.#stretch.rec.acceptWaveformFloat(Float32Array.from(new Int16Array(pcm), v => v / 32768), 16000);
  }

  /** Ask for the last letters. */
  finish() {
    if (!this.#stretch) return;
    this.#stretch.last = ++this.#stretch.sent;
    this.#stretch.rec.retrieveFinalResult();
  }

  close() {
    this.#stretch?.rec.remove();
    this.#stretch = null;
  }
}
