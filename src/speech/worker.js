'use strict';

// Speech inference worker: runs in an Electron utilityProcess (forked by
// worker-client.js) because sherpa-onnx's decode() is synchronous and would
// stall the main process. Owns one OnlineRecognizer (Nemotron streaming
// transducer), one OnlineStream per utterance, and sherpa's Silero Vad.
//
// Protocol (main ↔ worker). Everything is structured-cloned JSON-ish data;
// `samples` / `preroll` are Float32Array, 16 kHz mono. Requests may carry a
// `seq` number, which the reply (or an error) echoes so the client can match
// them up.
//
//   → init { seq, modelPaths: { encoder, decoder, joiner, tokens, vad },
//            chunk?, numThreads?, vad?: { threshold, minSilenceDuration,
//            minSpeechDuration, maxSpeechDuration }, tailSec? }
//                                    ← ready { seq, info } | error { seq, message }
//   → audio { seq, samples }        ← vad { seq, probs }   one 1/0 per 512-sample hop
//   → begin { id, preroll? }        open an utterance stream (feeds preroll)
//   → feed { id, samples }          ← partial { id, text } only when the text changed
//   → end { seq, id }               ← final { seq, id, text, stats }
//   → cancel { id }                 drop an utterance without decoding the rest
//   → reset                         clear the VAD (state and partial hop)
//   → release { seq }               ← released { seq }, then the process exits
//
// Errors that belong to no request arrive as error { message, op?, id? }.

const os = require('node:os');

const SAMPLE_RATE = 16000;
const HOP = 512; // Silero's window at 16 kHz; one VAD value per hop
const FEATURE_DIM = 128;
// Silence fed before inputFinished() so the last chunk and its right context
// get encoded (same as scripts/nemotron-spike.js). Tune in Phase 7.
const DEFAULT_TAIL_SEC = 1.2;
const LANGUAGE = 'en'; // never leave it unset: unset = auto-detect + a language tag in the text

// Silero defaults. The streamer's endSilenceMs stays the source of truth for
// ending an utterance, so sherpa's own hangover is kept short.
const VAD_DEFAULTS = {
  threshold: 0.5,
  minSilenceDuration: 0.1,
  minSpeechDuration: 0.1,
  // sherpa forces a split (by raising the threshold) past this; keep it out
  // of the way of the streamer's own long-utterance split.
  maxSpeechDuration: 600,
};
const VAD_BUFFER_SEC = 60; // sherpa grows it if a segment runs longer

function defaultThreads() {
  return Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));
}

function toFloat32(x) {
  if (x == null) return new Float32Array(0);
  if (x instanceof Float32Array) return x;
  if (ArrayBuffer.isView(x) || Array.isArray(x)) return Float32Array.from(x);
  if (x instanceof ArrayBuffer) return new Float32Array(x);
  throw new TypeError('samples must be a Float32Array');
}

/**
 * The worker's state machine, independent of how messages arrive.
 * `post(msg)` sends a reply; `exit()` ends the process after `release`.
 */
function createHandler({ sherpa, post, exit = () => {} }) {
  let recognizer = null;
  let vad = null;
  let tailSec = DEFAULT_TAIL_SEC;
  let carry = new Float32Array(0); // VAD samples short of a full hop
  const utterances = new Map(); // id -> { stream, last, audioSamples, busyMs }

  function requireReady(op) {
    if (!recognizer) throw new Error(`${op} before init`);
  }

  function init(msg) {
    releaseModels();
    const p = msg.modelPaths || {};
    for (const k of ['encoder', 'decoder', 'joiner', 'tokens', 'vad']) {
      if (!p[k]) throw new Error(`init: modelPaths.${k} missing`);
    }
    const numThreads = Number(msg.numThreads) > 0 ? Number(msg.numThreads) : defaultThreads();
    tailSec = msg.tailSec != null ? Number(msg.tailSec) : DEFAULT_TAIL_SEC;

    const t0 = performance.now();
    recognizer = new sherpa.OnlineRecognizer({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: FEATURE_DIM },
      modelConfig: {
        transducer: { encoder: p.encoder, decoder: p.decoder, joiner: p.joiner },
        tokens: p.tokens,
        numThreads,
        provider: 'cpu',
        debug: 0,
      },
      decodingMethod: 'greedy_search',
      enableEndpoint: 0, // the streamer decides where utterances end
    });
    const loadMs = performance.now() - t0;

    const vadOpts = { ...VAD_DEFAULTS, ...(msg.vad || {}) };
    vad = new sherpa.Vad(
      {
        sileroVad: { model: p.vad, windowSize: HOP, ...vadOpts },
        sampleRate: SAMPLE_RATE,
        numThreads: 1,
        provider: 'cpu',
        debug: 0,
      },
      VAD_BUFFER_SEC,
    );
    carry = new Float32Array(0);

    // Warm-up: the first decodes allocate and pick kernels.
    const w0 = performance.now();
    const warm = new Float32Array(2 * SAMPLE_RATE);
    for (let i = 0; i < warm.length; i++) warm[i] = (Math.random() - 0.5) * 0.002;
    const s = openStream();
    s.acceptWaveform({ samples: warm, sampleRate: SAMPLE_RATE });
    s.inputFinished();
    while (recognizer.isReady(s)) recognizer.decode(s);
    const warmupMs = performance.now() - w0;

    post({
      type: 'ready',
      seq: msg.seq,
      info: { sampleRate: SAMPLE_RATE, hopSamples: HOP, chunk: msg.chunk ?? null, numThreads, tailSec, loadMs, warmupMs, pid: process.pid },
    });
  }

  function openStream() {
    const stream = recognizer.createStream();
    stream.setOption('language', LANGUAGE);
    return stream;
  }

  function audio(msg) {
    requireReady('audio');
    const samples = toFloat32(msg.samples);
    let buf = samples;
    if (carry.length) {
      buf = new Float32Array(carry.length + samples.length);
      buf.set(carry);
      buf.set(samples, carry.length);
    }
    const probs = [];
    let off = 0;
    for (; off + HOP <= buf.length; off += HOP) {
      vad.acceptWaveform(buf.subarray(off, off + HOP));
      probs.push(vad.isDetected() ? 1 : 0);
    }
    carry = buf.slice(off);
    // We only want the per-hop flag; drop finished segments so they don't pile up.
    while (!vad.isEmpty()) vad.pop();
    post({ type: 'vad', seq: msg.seq, probs });
  }

  function accept(u, samples) {
    if (!samples.length) return;
    const t0 = performance.now();
    u.stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
    u.audioSamples += samples.length;
    while (recognizer.isReady(u.stream)) recognizer.decode(u.stream);
    u.busyMs += performance.now() - t0;
  }

  function resultText(u) {
    return recognizer.getResult(u.stream).text.trim();
  }

  function emitPartial(id, u) {
    const text = resultText(u);
    if (text !== u.last) {
      u.last = text;
      post({ type: 'partial', id, text });
    }
  }

  function begin(msg) {
    requireReady('begin');
    if (msg.id == null) throw new Error('begin: id missing');
    const u = { stream: openStream(), last: '', audioSamples: 0, busyMs: 0 };
    utterances.set(msg.id, u); // a repeated id replaces the old stream
    const preroll = toFloat32(msg.preroll);
    if (preroll.length) {
      accept(u, preroll);
      emitPartial(msg.id, u);
    }
  }

  function getUtterance(op, id) {
    requireReady(op);
    const u = utterances.get(id);
    if (!u) throw new Error(`${op}: no open utterance ${id}`);
    return u;
  }

  function feed(msg) {
    const u = getUtterance('feed', msg.id);
    accept(u, toFloat32(msg.samples));
    emitPartial(msg.id, u);
  }

  function end(msg) {
    const u = getUtterance('end', msg.id);
    utterances.delete(msg.id);
    const t0 = performance.now();
    const tail = Math.round(SAMPLE_RATE * tailSec);
    if (tail > 0) u.stream.acceptWaveform({ samples: new Float32Array(tail), sampleRate: SAMPLE_RATE });
    u.stream.inputFinished();
    while (recognizer.isReady(u.stream)) recognizer.decode(u.stream);
    const text = resultText(u);
    const drainMs = performance.now() - t0;
    u.busyMs += drainMs;
    const audioMs = (u.audioSamples / SAMPLE_RATE) * 1000;
    post({
      type: 'final',
      seq: msg.seq,
      id: msg.id,
      text,
      stats: { audioMs, busyMs: u.busyMs, drainMs, rtf: u.busyMs / (audioMs + tailSec * 1000) },
    });
  }

  function cancel(msg) {
    utterances.delete(msg.id);
  }

  function reset() {
    carry = new Float32Array(0);
    if (vad) vad.reset();
  }

  function releaseModels() {
    utterances.clear();
    recognizer = null; // native handles are freed when collected
    vad = null;
    carry = new Float32Array(0);
  }

  function release(msg) {
    releaseModels();
    post({ type: 'released', seq: msg.seq });
    exit();
  }

  const ops = { init, audio, begin, feed, end, cancel, reset, release };

  return function handle(msg) {
    const op = msg && ops[msg.type];
    try {
      if (!op) throw new Error(`unknown message type ${msg && msg.type}`);
      op(msg);
    } catch (error) {
      const reply = { type: 'error', op: msg && msg.type, message: String((error && error.message) || error) };
      if (msg && msg.seq != null) reply.seq = msg.seq;
      if (msg && msg.id != null) reply.id = msg.id;
      post(reply);
    }
  };
}

if (process.parentPort) {
  const port = process.parentPort;
  let sherpa;
  try {
    sherpa = require('sherpa-onnx-node');
  } catch (error) {
    // Report it on every init; the client sees a normal init failure.
    sherpa = null;
    port.postMessage({ type: 'error', message: `cannot load sherpa-onnx-node: ${error && error.message}` });
  }
  const handle = sherpa
    ? createHandler({
        sherpa,
        post: (m) => port.postMessage(m),
        exit: () => setTimeout(() => process.exit(0), 10),
      })
    : (msg) => port.postMessage({ type: 'error', op: msg && msg.type, seq: msg && msg.seq, message: 'sherpa-onnx-node failed to load' });
  port.on('message', (e) => handle(e.data));
}

module.exports = { createHandler, HOP, SAMPLE_RATE };
