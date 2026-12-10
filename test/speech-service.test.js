'use strict';
// SpeechService with every collaborator faked: the engine, models, mic,
// streamer and typing modules are swapped in require.cache before
// src/speech/index.js loads, so no model, Electron window or keyboard is used.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { StateController, STATES } = require('../src/state');

const src = (p) => path.join(__dirname, '..', 'src', p);
function stub(file, exports) {
  const id = require.resolve(src(file));
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

// Shared fake state, reset per test.
let world;
function resetWorld() {
  world = { engines: [], mics: [], streamers: [], typing: { active: false, starts: 0, stops: 0 }, downloadGate: null, loadGate: null };
}
resetWorld();

const quiet = () => {};
stub('typing/logger.js', { logger: { debug: quiet, info: quiet, warn: quiet, error: quiet } });
stub('speech/models.js', {
  hasModel: () => true,
  ensureModel: async (spec) => {
    if (world.downloadGate) await world.downloadGate.promise;
    return `/models/${spec.file || 'x'}`;
  },
});
stub('speech/engine.js', {
  createEngine: async () => {
    if (world.loadGate) await world.loadGate.promise;
    const e = new EventEmitter();
    e.ready = true;
    e.variant = 'int8';
    e.released = 0;
    e.release = async () => {
      e.released++;
      e.ready = false;
    };
    world.engines.push(e);
    return e;
  },
});
stub('speech/streamer.js', {
  Streamer: class extends EventEmitter {
    constructor({ engine }) {
      super();
      this.engine = engine;
      this.modes = [];
      world.streamers.push(this);
    }
    setMode(m) {
      this.modes.push(m);
    }
    newSegment() {}
    pushAudio() {}
  },
});
stub('speech/capture.js', {
  MicCapture: class extends EventEmitter {
    constructor() {
      super();
      this.on_ = false;
      this.starts = 0;
      this.stops = 0;
      world.mics.push(this);
    }
    setDevice() {}
    async start() {
      this.starts++;
      this.on_ = true;
    }
    stop() {
      this.stops++;
      this.on_ = false;
    }
    destroy() {}
  },
});
stub('typing/index.js', {
  isSessionActive: () => world.typing.active,
  startSession: async () => {
    world.typing.starts++;
    world.typing.active = true;
  },
  stopSession: () => {
    world.typing.stops++;
    world.typing.active = false;
  },
  queueEdit: () => {},
});

const { SpeechService } = require('../src/speech');

function setup() {
  resetWorld();
  const controller = new StateController({ getSettings: () => ({ sleepTimerSeconds: 0 }) });
  const svc = new SpeechService({ controller, getSettings: () => ({}), modelsDir: '/models' });
  // As main.js does: every state change re-syncs.
  controller.on('change', () => svc.sync());
  return { controller, svc, mic: world.mics[0] };
}

test('off → awake → off → awake loads the engine once and keeps it loaded while off', async () => {
  const { controller, svc, mic } = setup();

  controller.activate();
  await svc.syncing;
  assert.strictEqual(world.engines.length, 1);
  assert.strictEqual(svc.status.phase, 'ready');
  assert.ok(mic.on_ && world.typing.active);
  const streamer = world.streamers[0];
  assert.deepStrictEqual(streamer.modes, ['listen']);

  controller.deactivate();
  await svc.syncing;
  assert.strictEqual(mic.on_, false);
  assert.strictEqual(world.typing.stops, 1);
  assert.deepStrictEqual(streamer.modes, ['listen', 'off']);
  assert.strictEqual(svc.status.phase, 'idle');
  assert.strictEqual(svc.engine, world.engines[0], 'model stays loaded while off');
  assert.strictEqual(world.engines[0].released, 0);

  controller.activate();
  await svc.syncing;
  assert.strictEqual(world.engines.length, 1, 'no second load');
  assert.strictEqual(svc.streamer, streamer);
  assert.deepStrictEqual(streamer.modes, ['listen', 'off', 'listen']);
  assert.ok(mic.on_ && world.typing.active);
});

test('a worker crash reports an error, turns off and drops the engine; the next activation reloads', async () => {
  const { controller, svc, mic } = setup();
  controller.activate();
  await svc.syncing;
  const dead = world.engines[0];

  dead.ready = false; // the worker died
  dead.emit('error', new Error('worker exited'));
  await svc.syncing;
  assert.strictEqual(controller.state, STATES.OFF);
  assert.strictEqual(svc.status.phase, 'error');
  assert.strictEqual(svc.engine, null);
  assert.strictEqual(svc.streamer, null);
  assert.strictEqual(dead.released, 1);
  assert.strictEqual(mic.on_, false);
  assert.strictEqual(world.typing.active, false);

  controller.activate();
  await svc.syncing;
  assert.strictEqual(world.engines.length, 2);
  assert.strictEqual(svc.engine, world.engines[1]);
  assert.strictEqual(svc.status.phase, 'ready');
  assert.ok(mic.on_);
});

test('an engine error while ready is only logged', async () => {
  const { controller, svc } = setup();
  controller.activate();
  await svc.syncing;
  world.engines[0].emit('error', new Error('stray'));
  await svc.syncing;
  assert.strictEqual(controller.state, STATES.AWAKE);
  assert.strictEqual(svc.engine, world.engines[0]);
});

test('turning off during the download ends off, with the model loaded but the mic and typing idle', async () => {
  const { controller, svc, mic } = setup();
  world.downloadGate = deferred();
  controller.activate();
  await new Promise((r) => setImmediate(r));
  controller.deactivate();
  world.downloadGate.resolve();
  await svc.syncing;
  assert.strictEqual(controller.state, STATES.OFF);
  assert.strictEqual(world.engines.length, 1);
  assert.strictEqual(mic.starts, 0);
  assert.strictEqual(world.typing.starts, 0);
  assert.strictEqual(world.streamers[0].modes.at(-1), 'off');
  assert.strictEqual(svc.status.phase, 'idle');
});

test('off and on again during the load ends awake, loaded once', async () => {
  const { controller, svc, mic } = setup();
  world.loadGate = deferred();
  controller.activate();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(svc.status.phase, 'loading');
  controller.deactivate();
  controller.activate();
  world.loadGate.resolve();
  await svc.syncing;
  assert.strictEqual(controller.state, STATES.AWAKE);
  assert.strictEqual(world.engines.length, 1);
  assert.ok(mic.on_ && world.typing.active);
  assert.strictEqual(world.streamers[0].modes.at(-1), 'listen');
  assert.strictEqual(svc.status.phase, 'ready');
});
