'use strict';

// Runs on the audio thread. The AudioContext is created at 16 kHz, so
// Chromium has already resampled the mic; this just batches 128-sample
// render quanta into ~100 ms chunks and posts them to the page.
const CHUNK = 1600;

class ChunkProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(CHUNK);
    this.n = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      let i = 0;
      while (i < channel.length) {
        const take = Math.min(CHUNK - this.n, channel.length - i);
        this.buf.set(channel.subarray(i, i + take), this.n);
        this.n += take;
        i += take;
        if (this.n === CHUNK) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(CHUNK);
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('chunk-processor', ChunkProcessor);
