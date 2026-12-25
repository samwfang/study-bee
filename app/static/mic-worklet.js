/** Averages the microphone down to 16 kHz mono and posts 100 ms pieces of 16-bit audio with their loudness. */
class Mic extends AudioWorkletProcessor {
  step = sampleRate / 16000;
  out = new Int16Array(1600);
  n = 0; sum = 0; count = 0; pos = 0; energy = 0;

  process([[channel]]) {
    for (const s of channel ?? []) {
      this.sum += s;
      this.count++;
      if (++this.pos < this.step) continue;
      this.pos -= this.step;
      const v = Math.max(-1, Math.min(1, this.sum / this.count));
      this.sum = this.count = 0;
      this.out[this.n++] = v * 32767;
      this.energy += v * v;
      if (this.n === this.out.length) {
        this.port.postMessage({ pcm: this.out.slice().buffer, level: Math.sqrt(this.energy / this.n) });
        this.n = this.energy = 0;
      }
    }
    return true;
  }
}
registerProcessor('mic', Mic);
