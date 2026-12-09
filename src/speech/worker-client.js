'use strict';

// Main-process client for src/speech/worker.js: forks the worker in a
// utilityProcess, wraps its message protocol in promises and events, and
// survives a worker crash (pending calls reject, an 'error' event fires, and
// the next init() forks a fresh worker). Phase 2's engine.js builds on this.
//
//   const client = new WorkerClient();
//   await client.init({ modelPaths, chunk: 560 });
//   const probs = await client.vadPush(chunk);       // one 1/0 per 512-sample hop
//   client.begin(id, preroll); client.feed(id, chunk);
//   client.on('partial', ({ id, text }) => …);
//   const text = await client.end(id);
//   await client.release();
//
// Events: 'partial' { id, text }, 'error' Error (crash or an error that
// belongs to no call), 'exit' { code, expected }.

const path = require('node:path');
const { EventEmitter } = require('node:events');

const WORKER_PATH = path.join(__dirname, 'worker.js');

/**
 * Default transport: Electron utilityProcess. A transport is
 * { post(msg, transfer), onMessage(fn), onExit(fn), kill(), pid? }.
 * Electron only transfers MessagePorts, so audio buffers are copied by
 * structured clone here (16 kHz audio is ~64 KB/s, so that's cheap).
 */
function forkUtilityProcess({ workerPath = WORKER_PATH, log } = {}) {
  const { utilityProcess } = require('electron');
  const child = utilityProcess.fork(workerPath, [], { serviceName: 'cbb-speech', stdio: 'pipe' });
  if (log) {
    const pipe = (stream, level) =>
      stream &&
      stream.on('data', (d) => {
        for (const line of String(d).split(/\r?\n/)) if (line.trim()) log(level, `speech worker: ${line}`);
      });
    pipe(child.stdout, 'info');
    pipe(child.stderr, 'warn');
  }
  return {
    get pid() {
      return child.pid;
    },
    post: (msg) => child.postMessage(msg),
    onMessage: (fn) => child.on('message', fn),
    onExit: (fn) => child.on('exit', fn),
    kill: () => child.kill(),
  };
}

/** Copy into a compact buffer the worker can own (and we can transfer). */
function ownCopy(samples) {
  if (!(samples instanceof Float32Array)) return Float32Array.from(samples || []);
  return samples.slice();
}

class WorkerClient extends EventEmitter {
  /**
   * @param {object} [opts]
   * @param {Function} [opts.spawn] returns a transport (default: utilityProcess)
   * @param {Function} [opts.log] (level, message, meta?) for worker output and crashes
   */
  constructor({ spawn = forkUtilityProcess, log = null, releaseTimeoutMs = 3000 } = {}) {
    super();
    this._releaseTimeoutMs = releaseTimeoutMs;
    this._spawn = spawn;
    this._log = log;
    this._transport = null;
    this._ready = false;
    this._initPromise = null;
    this._seq = 0;
    this._pending = new Map(); // seq -> { resolve, reject, op }
    this._releasing = false;
    this.info = null;
  }

  get ready() {
    return this._ready;
  }

  /** Fork the worker (if needed) and load the models. Idempotent while ready. */
  init(opts) {
    if (this._ready) return Promise.resolve(this.info);
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      try {
        if (!this._transport) this._start();
        this.info = await this._request('init', opts);
        this._ready = true;
        return this.info;
      } finally {
        this._initPromise = null;
      }
    })();
    return this._initPromise;
  }

  /** Push capture audio through the VAD. Resolves to one 1/0 per 512-sample hop. */
  vadPush(samples) {
    return this._request('audio', { samples: ownCopy(samples) }, true);
  }

  /** Clear the VAD state and any partial hop. */
  vadReset() {
    return this._send({ type: 'reset' });
  }

  /** Open an utterance stream, optionally starting with preroll audio. */
  begin(id, preroll) {
    const msg = { type: 'begin', id };
    if (preroll && preroll.length) msg.preroll = ownCopy(preroll);
    return this._send(msg, msg.preroll ? [msg.preroll.buffer] : undefined);
  }

  feed(id, samples) {
    const own = ownCopy(samples);
    return this._send({ type: 'feed', id, samples: own }, [own.buffer]);
  }

  /** Finish an utterance; resolves to its final text. */
  end(id) {
    return this._request('end', { id }).then((m) => m.text);
  }

  /** Like end(), but resolves to the whole final message ({ text, stats }). */
  endWithStats(id) {
    return this._request('end', { id });
  }

  cancel(id) {
    return this._send({ type: 'cancel', id });
  }

  /** Free the models and let the worker exit. */
  async release() {
    if (!this._transport) return;
    const transport = this._transport;
    this._releasing = true;
    this._ready = false;
    const exited = new Promise((resolve) => transport.onExit(() => resolve('exited')));
    const within = (ms) => {
      let timer;
      const t = new Promise((resolve) => (timer = setTimeout(resolve, ms, 'timeout')));
      return Promise.race([exited, t]).finally(() => clearTimeout(timer));
    };
    this._request('release', {}).catch(() => {});
    // Wait for the process itself to go, so a later init() forks a fresh one.
    if ((await within(this._releaseTimeoutMs)) === 'timeout') {
      transport.kill();
      if ((await within(1000)) === 'timeout' && this._transport === transport) this._onExit(null);
    }
  }

  // ---- internals -------------------------------------------------------

  _start() {
    const transport = this._spawn({ log: this._log });
    this._transport = transport;
    this._releasing = false;
    transport.onMessage((msg) => {
      if (this._transport === transport) this._onMessage(msg);
    });
    transport.onExit((code) => {
      if (this._transport === transport) this._onExit(code);
    });
  }

  _send(msg, transfer) {
    if (!this._transport || (!this._ready && msg.type !== 'init')) return false;
    this._transport.post(msg, transfer);
    return true;
  }

  _request(type, fields, transferSamples = false) {
    if (!this._transport) return Promise.reject(new Error(`speech worker not running (${type})`));
    if (!this._ready && type !== 'init' && type !== 'release') {
      return Promise.reject(new Error(`speech worker not ready (${type})`));
    }
    const seq = ++this._seq;
    return new Promise((resolve, reject) => {
      this._pending.set(seq, { resolve, reject, op: type });
      const msg = { type, seq, ...fields };
      this._transport.post(msg, transferSamples && msg.samples ? [msg.samples.buffer] : undefined);
    });
  }

  _settle(seq, fn, value) {
    const p = this._pending.get(seq);
    if (!p) return false;
    this._pending.delete(seq);
    p[fn](value);
    return true;
  }

  _onMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'ready':
        this._settle(msg.seq, 'resolve', msg.info || {});
        break;
      case 'vad':
        this._settle(msg.seq, 'resolve', msg.probs || []);
        break;
      case 'final':
        this._settle(msg.seq, 'resolve', msg);
        break;
      case 'released':
        this._settle(msg.seq, 'resolve', undefined);
        break;
      case 'partial':
        this.emit('partial', { id: msg.id, text: msg.text });
        break;
      case 'error': {
        const error = new Error(msg.message || 'speech worker error');
        error.op = msg.op;
        if (msg.id != null) error.id = msg.id;
        if (msg.seq != null && this._settle(msg.seq, 'reject', error)) break;
        this._log && this._log('warn', 'speech worker error', { op: msg.op, id: msg.id, message: msg.message });
        this._emitError(error);
        break;
      }
      default:
        break;
    }
  }

  _onExit(code) {
    const expected = this._releasing;
    this._transport = null;
    this._ready = false;
    this._releasing = false;
    const error = new Error(`speech worker exited (code ${code})`);
    error.code = code;
    for (const [seq, p] of this._pending) {
      this._pending.delete(seq);
      if (expected && p.op === 'release') p.resolve();
      else p.reject(error);
    }
    if (!expected) {
      this._log && this._log('error', 'speech worker crashed', { code });
      this._emitError(error);
    }
    this.emit('exit', { code, expected });
  }

  _emitError(error) {
    // An 'error' event with no listener would throw in the main process.
    if (this.listenerCount('error')) this.emit('error', error);
  }
}

module.exports = { WorkerClient, forkUtilityProcess, WORKER_PATH };
