import { Ear } from './backend.js';

/**
 * Live spelling. While listening, letters arrive through onletters as they are spoken.
 * Audio goes only to the ear, and only while listening.
 */
export class Mic {
  listening = false;
  #n = 0;           // which stretch of speech we're on; late replies for older ones are ignored
  #recent = [];     // last moments before listening, so the first letter isn't clipped
  #ended = null;

  constructor({ onletters, onlevel, muted }) {
    Object.assign(this, { onletters, onlevel, muted });
  }

  /** Ask for the microphone and connect. Safe to call repeatedly. */
  open() {
    return this.ready ??= this.#open().catch(e => { this.close(); throw e; });
  }

  async #open() {
    this.context = new AudioContext();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch {
      throw new Error('Allow the microphone in your browser to spell out loud.');
    }
    if (this.closed) return this.#stopTracks(); // left the page while the browser was asking
    await this.context.audioWorklet.addModule('mic-worklet.js');
    const node = new AudioWorkletNode(this.context, 'mic', { numberOfOutputs: 0 });
    node.port.onmessage = e => this.#heard(e.data);
    this.context.createMediaStreamSource(this.stream).connect(node);
    this.context.resume();

    this.ear = new Ear(reply => this.#reply(reply), () => this.close());
    await this.ear.open();
    if (this.closed) return this.ear.close();
    this.opened = true;
  }

  #heard({ pcm, level }) {
    if (this.muted()) { this.#recent = []; return; }
    if (this.listening) {
      this.ear?.hear(pcm);
      this.onlevel(level);
    } else {
      this.#recent = [...this.#recent.slice(-2), pcm];
    }
  }

  #reply({ n, letters, end }) {
    if (n !== this.#n) return;
    if (letters) this.onletters(letters);
    if (end) this.#ended?.();
  }

  start() {
    this.context?.resume();
    this.listening = true;
    this.fresh();
    this.#recent.forEach(pcm => this.ear.hear(pcm));
    this.#recent = [];
  }

  /** Begin a new stretch: what was said so far is settled or no longer matters. */
  fresh() {
    this.ear?.start(++this.#n);
  }

  /** Wait for the last letters to come through. */
  async settle() {
    if (!this.ear || this.closed) return;
    await new Promise(done => {
      const timer = setTimeout(done, this.ear.patience ?? 1500);
      this.#ended = () => { clearTimeout(timer); done(); };
      this.ear.finish();
    });
    this.#ended = null;
  }

  async stop() {
    await new Promise(r => setTimeout(r, 200)); // people let go just before the last letter ends
    await this.settle();
    this.listening = false;
    this.onlevel(0);
  }

  #stopTracks() {
    this.stream?.getTracks().forEach(t => t.stop());
    if (this.context?.state !== 'closed') this.context?.close();
  }

  close() {
    this.closed = true;
    this.listening = false;
    this.#stopTracks();
    this.ear?.close();
  }
}
