'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createHandler, HOP, SAMPLE_RATE } = require('../src/speech/worker');

// Fake sherpa-onnx: the recognizer "decodes" 1 word per 8000 loud samples
// accepted (ready once per 1280 samples of input), and the Vad is "detected"
// when the last window it saw was loud.
function fakeSherpa() {
  const made = { recognizers: [], streams: [], vads: [] };
  class OnlineStream {
    constructor() {
      this.options = {};
      this.loud = 0;
      this.total = 0;
      this.decoded = 0;
      this.finished = false;
      made.streams.push(this);
    }
    setOption(k, v) {
      this.options[k] = v;
    }
    acceptWaveform({ samples, sampleRate }) {
      assert.strictEqual(sampleRate, SAMPLE_RATE);
      assert.ok(samples instanceof Float32Array);
      this.total += samples.length;
      for (const v of samples) if (Math.abs(v) > 0.1) this.loud++;
    }
    inputFinished() {
      this.finished = true;
    }
  }
  class OnlineRecognizer {
    constructor(config) {
      this.config = config;
      made.recognizers.push(this);
    }
    createStream() {
      return new OnlineStream();
    }
    isReady(s) {
      return s.decoded + 1280 <= s.total;
    }
    decode(s) {
      s.decoded += 1280;
    }
    getResult(s) {
      const n = Math.floor(s.loud / 8000);
      return { text: ' ' + Array.from({ length: n }, (_, k) => `w${k + 1}`).join(' ') };
    }
  }
  class Vad {
    constructor(config, bufferSec) {
      this.config = config;
      this.bufferSec = bufferSec;
      this.windows = [];
      this.segments = 0;
      this.pops = 0;
      this.resets = 0;
      made.vads.push(this);
    }
    acceptWaveform(w) {
      assert.strictEqual(w.length, HOP);
      this.windows.push(w[0]);
      this.detected = Math.abs(w[0]) > 0.1;
      if (!this.detected && this.windows.length > 1 && Math.abs(this.windows.at(-2)) > 0.1) this.segments++;
    }
    isDetected() {
      return this.detected;
    }
    isEmpty() {
      return this.segments === 0;
    }
    pop() {
      this.segments--;
      this.pops++;
    }
    reset() {
      this.resets++;
      this.detected = false;
    }
  }
  return { OnlineRecognizer, Vad, made };
}

function setup() {
  const sherpa = fakeSherpa();
  const out = [];
  let exited = 0;
  const handle = createHandler({ sherpa, post: (m) => out.push(m), exit: () => exited++ });
  return { sherpa, out, handle, exits: () => exited, take: () => out.splice(0) };
}

const MODELS = { encoder: 'enc.onnx', decoder: 'dec.onnx', joiner: 'join.onnx', tokens: 'tokens.txt', vad: 'silero_vad.onnx' };
const loud = (n) => new Float32Array(n).fill(0.5);

test('init builds a beam-search recognizer and a Silero Vad, warms up, replies ready', () => {
  const t = setup();
  t.handle({ type: 'init', seq: 1, modelPaths: MODELS, chunk: 560, numThreads: 3 });
  const [ready] = t.take();
  assert.strictEqual(ready.type, 'ready');
  assert.strictEqual(ready.seq, 1);
  assert.strictEqual(ready.info.numThreads, 3);
  assert.strictEqual(ready.info.chunk, 560);
  assert.strictEqual(ready.info.hopSamples, 512);
  const rc = t.sherpa.made.recognizers[0].config;
  assert.strictEqual(rc.decodingMethod, 'modified_beam_search');
  assert.strictEqual(rc.maxActivePaths, 4);
  assert.strictEqual(rc.modelConfig.numThreads, 3);
  assert.strictEqual(rc.modelConfig.transducer.encoder, 'enc.onnx');
  assert.strictEqual(rc.featConfig.featureDim, 128);
  const vc = t.sherpa.made.vads[0].config;
  assert.strictEqual(vc.sileroVad.model, 'silero_vad.onnx');
  assert.strictEqual(vc.sileroVad.windowSize, 512);
  // The warm-up stream is English too.
  assert.strictEqual(t.sherpa.made.streams[0].options.language, 'en');
});

test('init defaults threads to min(4, cores/2) and reports missing paths', () => {
  const t = setup();
  t.handle({ type: 'init', seq: 1, modelPaths: { ...MODELS, vad: '' } });
  assert.deepStrictEqual(t.take(), [{ type: 'error', op: 'init', seq: 1, message: 'init: modelPaths.vad missing' }]);
  t.handle({ type: 'init', seq: 2, modelPaths: MODELS });
  const cores = require('node:os').cpus().length;
  assert.strictEqual(t.take()[0].info.numThreads, Math.max(1, Math.min(4, Math.floor(cores / 2))));
});

test('requests before init fail with their seq', () => {
  const t = setup();
  t.handle({ type: 'audio', seq: 7, samples: loud(HOP) });
  t.handle({ type: 'end', seq: 8, id: 'a' });
  t.handle({ type: 'bogus' });
  assert.deepStrictEqual(t.take(), [
    { type: 'error', op: 'audio', seq: 7, message: 'audio before init' },
    { type: 'error', op: 'end', seq: 8, id: 'a', message: 'end before init' },
    { type: 'error', op: 'bogus', message: 'unknown message type bogus' },
  ]);
});

test('audio is fed to the VAD in 512-sample windows with 1/0 per hop', () => {
  const t = setup();
  t.handle({ type: 'init', seq: 1, modelPaths: MODELS });
  t.take();
  const vad = t.sherpa.made.vads[0];
  const a = new Float32Array(HOP * 2 + 200);
  a.fill(0.5, HOP, HOP * 2);
  t.handle({ type: 'audio', seq: 2, samples: a });
  t.handle({ type: 'audio', seq: 3, samples: loud(HOP - 200) }); // completes the carried hop (starts quiet)
  t.handle({ type: 'audio', seq: 4, samples: loud(100) }); // short of a hop
  assert.deepStrictEqual(t.take(), [
    { type: 'vad', seq: 2, probs: [0, 1] },
    { type: 'vad', seq: 3, probs: [0] },
    { type: 'vad', seq: 4, probs: [] },
  ]);
  assert.ok(vad.pops >= 1, 'finished segments are popped');
  assert.ok(vad.isEmpty());

  // reset drops the partial hop and resets the detector
  t.handle({ type: 'reset' });
  assert.strictEqual(vad.resets, 1);
  t.handle({ type: 'audio', seq: 5, samples: loud(HOP) });
  assert.deepStrictEqual(t.take(), [{ type: 'vad', seq: 5, probs: [1] }]);
});

test('every utterance stream is English; partials only when the text changes', () => {
  const t = setup();
  t.handle({ type: 'init', seq: 1, modelPaths: MODELS, tailSec: 0.5 });
  t.take();
  t.handle({ type: 'begin', id: 'u1', preroll: loud(8000) });
  t.handle({ type: 'feed', id: 'u1', samples: loud(4000) });
  t.handle({ type: 'feed', id: 'u1', samples: loud(4000) });
  t.handle({ type: 'feed', id: 'u1', samples: new Float32Array(4000) });
  assert.deepStrictEqual(t.take(), [
    { type: 'partial', id: 'u1', text: 'w1' },
    { type: 'partial', id: 'u1', text: 'w1 w2' },
  ]);
  const stream = t.sherpa.made.streams.at(-1);
  assert.strictEqual(stream.options.language, 'en');

  t.handle({ type: 'end', seq: 2, id: 'u1' });
  const [final] = t.take();
  assert.strictEqual(final.type, 'final');
  assert.strictEqual(final.seq, 2);
  assert.strictEqual(final.text, 'w1 w2');
  assert.ok(stream.finished, 'inputFinished was called');
  assert.strictEqual(stream.total, 20000 + 8000, 'tail padding of tailSec was fed');
  assert.strictEqual(final.stats.audioMs, 1250);

  // The stream is gone after end; a new utterance gets a new English stream.
  t.handle({ type: 'feed', id: 'u1', samples: loud(10) });
  assert.deepStrictEqual(t.take(), [{ type: 'error', op: 'feed', id: 'u1', message: 'feed: no open utterance u1' }]);
  t.handle({ type: 'begin', id: 'u2' });
  assert.strictEqual(t.sherpa.made.streams.at(-1).options.language, 'en');
  assert.notStrictEqual(t.sherpa.made.streams.at(-1), stream);
  assert.deepStrictEqual(t.take(), []);
});

test('cancel drops an utterance; release frees everything and exits', () => {
  const t = setup();
  t.handle({ type: 'init', seq: 1, modelPaths: MODELS });
  t.take();
  t.handle({ type: 'begin', id: 'u1' });
  t.handle({ type: 'cancel', id: 'u1' });
  t.handle({ type: 'end', seq: 2, id: 'u1' });
  assert.deepStrictEqual(t.take(), [{ type: 'error', op: 'end', seq: 2, id: 'u1', message: 'end: no open utterance u1' }]);
  t.handle({ type: 'release', seq: 3 });
  assert.deepStrictEqual(t.take(), [{ type: 'released', seq: 3 }]);
  assert.strictEqual(t.exits(), 1);
});
