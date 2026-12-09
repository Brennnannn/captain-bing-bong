'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createEngine } = require('../src/speech/engine');
const { RECOGNIZER, VAD } = require('../src/speech/config');

const modelPaths = { encoder: 'e', decoder: 'd', joiner: 'j', tokens: 't', vad: 'v' };

// Records calls; behaves like WorkerClient as far as the engine can tell.
function fakeClient({ failInit = null } = {}) {
  const c = new EventEmitter();
  c.calls = [];
  c.ready = false;
  c.released = 0;
  c.init = async (opts) => {
    c.calls.push(['init', opts]);
    if (failInit) throw failInit;
    c.ready = true;
    return { hopSamples: 512, numThreads: 4 };
  };
  c.vadPush = async (s) => (c.calls.push(['vadPush', s.length]), [1, 0]);
  c.vadReset = () => (c.calls.push(['vadReset']), true);
  c.begin = (id, pre) => (c.calls.push(['begin', id, pre ? pre.length : 0]), true);
  c.feed = (id, s) => (c.calls.push(['feed', id, s.length]), true);
  c.cancel = (id) => (c.calls.push(['cancel', id]), true);
  c.endWithStats = async (id) => (c.calls.push(['end', id]), { id, text: `text ${id}`, stats: { rtf: 0.3 } });
  c.release = async () => {
    c.released++;
    c.ready = false;
  };
  return c;
}

test('createEngine loads with config settings and exposes the streamer interface', async () => {
  const client = fakeClient();
  const engine = await createEngine({ modelPaths, client });
  const [, opts] = client.calls[0];
  assert.deepStrictEqual(opts.modelPaths, modelPaths);
  assert.strictEqual(opts.chunk, RECOGNIZER.chunkMs);
  assert.strictEqual(opts.tailSec, RECOGNIZER.tailSec);
  assert.deepStrictEqual(opts.vad, { ...VAD });
  assert.strictEqual(engine.hopSamples, 512);
  assert.strictEqual(engine.variant, 'cpu');
  assert.strictEqual(engine.ready, true);
  assert.strictEqual(engine.transcribe, undefined);
});

test('createEngine rejects missing model paths', async () => {
  await assert.rejects(createEngine({ modelPaths: { ...modelPaths, joiner: '' }, client: fakeClient() }), /modelPaths\.joiner/);
});

test('createEngine releases the worker when init fails', async () => {
  const client = fakeClient({ failInit: new Error('model not found') });
  await assert.rejects(createEngine({ modelPaths, client }), /model not found/);
  assert.strictEqual(client.released, 1);
});

test('calls pass through; end resolves to the final text', async () => {
  const client = fakeClient();
  const engine = await createEngine({ modelPaths, client });
  assert.deepStrictEqual(await engine.vadPush(new Float32Array(1024)), [1, 0]);
  const r = engine.vadReset();
  assert.ok(r instanceof Promise); // the streamer calls .catch() on it
  await r;
  engine.begin(1, new Float32Array(4800));
  engine.feed(1, new Float32Array(320));
  assert.strictEqual(await engine.end(1), 'text 1');
  engine.begin(2);
  engine.cancel(2);
  assert.deepStrictEqual(client.calls.slice(1), [
    ['vadPush', 1024],
    ['vadReset'],
    ['begin', 1, 4800],
    ['feed', 1, 320],
    ['end', 1],
    ['begin', 2, 0],
    ['cancel', 2],
  ]);
});

test('partial and error events are forwarded; none after release', async () => {
  const client = fakeClient();
  const engine = await createEngine({ modelPaths, client });
  const partials = [];
  const errors = [];
  engine.on('partial', (p) => partials.push(p));
  engine.on('error', (e) => errors.push(e.message));
  client.emit('partial', { id: 3, text: 'hello' });
  client.emit('error', new Error('speech worker exited (code 1)'));
  assert.deepStrictEqual(partials, [{ id: 3, text: 'hello' }]);
  assert.deepStrictEqual(errors, ['speech worker exited (code 1)']);

  await engine.release();
  assert.strictEqual(client.released, 1);
  assert.strictEqual(engine.ready, false);
  client.emit('partial', { id: 3, text: 'late' });
  assert.strictEqual(partials.length, 1);
});

test('an error with no listener does not throw', async () => {
  const client = fakeClient();
  await createEngine({ modelPaths, client });
  assert.doesNotThrow(() => client.emit('error', new Error('boom')));
});
