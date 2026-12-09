'use strict';

// Nemotron streaming ASR + Silero VAD, behind the interface Streamer uses.
// Inference runs in the speech worker (src/speech/worker.js, a utilityProcess)
// because sherpa-onnx decodes synchronously; this is its main-process side.
//
//   const engine = await createEngine({ modelPaths });
//   engine.hopSamples                  // 512 (one VAD value per hop)
//   await engine.vadPush(chunk)        // -> number[], 1/0 per hop
//   await engine.vadReset()
//   engine.begin(id, preroll)          // open an utterance stream
//   engine.feed(id, chunk)
//   await engine.end(id)               // -> final text
//   engine.cancel(id)
//   engine.on('partial', ({ id, text }) => …)
//   engine.on('error', (error) => …)   // worker crash, or an error no call owns
//   engine.ready                       // false once the worker has died
//   engine.variant                     // 'cpu'
//   await engine.release()
//
// After a worker crash every call fails (or is a no-op, for the fire-and-forget
// ones) and `ready` is false; the owner releases this engine and creates a new
// one on the next activation.

const { EventEmitter } = require('node:events');
const { logger } = require('../typing/logger');
const { WorkerClient } = require('./worker-client');
const { RECOGNIZER, VAD } = require('./config');

const MODEL_KEYS = ['encoder', 'decoder', 'joiner', 'tokens', 'vad'];

function logTo(level, message, meta) {
  const fn = logger[level] || logger.info;
  if (meta === undefined) fn.call(logger, message);
  else fn.call(logger, message, meta);
}

class Engine extends EventEmitter {
  constructor(client, info) {
    super();
    this.client = client;
    this.info = info;
    this.variant = 'cpu';
    this.hopSamples = info.hopSamples || 512;
    this._onPartial = (p) => this.emit('partial', p);
    // An 'error' event with no listener would throw in the main process.
    this._onError = (error) => this.listenerCount('error') && this.emit('error', error);
    client.on('partial', this._onPartial);
    client.on('error', this._onError);
  }

  get ready() {
    return this.client.ready;
  }

  vadPush(chunk) {
    return this.client.vadPush(chunk);
  }

  async vadReset() {
    this.client.vadReset();
  }

  begin(id, preroll) {
    this.client.begin(id, preroll);
  }

  feed(id, chunk) {
    this.client.feed(id, chunk);
  }

  end(id) {
    return this.client.endWithStats(id).then((m) => {
      if (m.stats) logger.debug('speech: utterance', { id, ...m.stats });
      return m.text || '';
    });
  }

  cancel(id) {
    this.client.cancel(id);
  }

  async release() {
    this.client.off('partial', this._onPartial);
    this.client.off('error', this._onError);
    await this.client.release();
  }
}

/**
 * Start the speech worker and load the models.
 * @param {object} opts
 * @param {object} opts.modelPaths { encoder, decoder, joiner, tokens, vad }
 * @param {WorkerClient} [opts.client] injected for tests
 */
async function createEngine({ modelPaths, client = null } = {}) {
  for (const k of MODEL_KEYS) {
    if (!modelPaths || !modelPaths[k]) throw new Error(`createEngine: modelPaths.${k} missing`);
  }
  client = client || new WorkerClient({ log: logTo });
  const opts = { modelPaths, chunk: RECOGNIZER.chunkMs, tailSec: RECOGNIZER.tailSec, vad: { ...VAD } };
  if (RECOGNIZER.numThreads > 0) opts.numThreads = RECOGNIZER.numThreads;
  let info;
  try {
    info = await client.init(opts);
  } catch (error) {
    await client.release().catch(() => {});
    throw error;
  }
  logger.info('speech: recognizer loaded', info);
  return new Engine(client, info);
}

module.exports = { createEngine, Engine };
