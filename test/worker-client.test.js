'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { MessageChannel } = require('node:worker_threads');
const { WorkerClient } = require('../src/speech/worker-client');

const HOP = 512;

// Close every fake worker's ports after each test, so a failing test can't
// leave a port open and hang the run.
const openPorts = [];
test.afterEach(() => {
  for (const p of openPorts.splice(0)) p.close();
});

// A fake speech worker on one end of a MessagePort pair. It speaks the
// worker protocol: VAD says 1 for loud hops, the "transcript" is one word
// per 1000 loud samples fed, and `crash()` / `failInit` simulate failures.
function fakeWorkerHarness({ failInitTimes = 0 } = {}) {
  const spawned = [];
  let failInit = failInitTimes;

  function spawn() {
    const { port1, port2 } = new MessageChannel();
    openPorts.push(port1, port2);
    const exitFns = [];
    let exited = false;
    const received = [];
    const utterances = new Map();
    let carry = 0;
    let carryLoud = [];

    const exit = (code) => {
      if (exited) return;
      exited = true;
      // Let queued messages drain first, like a real process exiting.
      setImmediate(() => {
        port1.close();
        for (const fn of exitFns) fn(code);
      });
    };

    port2.on('message', (msg) => {
      received.push(msg);
      if (w.stalled) return; // busy decoding: answers nothing
      const post = (m) => port2.postMessage(m);
      switch (msg.type) {
        case 'init':
          if (failInit > 0) {
            failInit--;
            post({ type: 'error', op: 'init', seq: msg.seq, message: 'model not found' });
          } else post({ type: 'ready', seq: msg.seq, info: { hopSamples: HOP, numThreads: 4 } });
          break;
        case 'audio': {
          const probs = [];
          const s = msg.samples;
          for (let i = 0; i < s.length; i++) {
            carryLoud.push(Math.abs(s[i]) > 0.1);
            if (++carry === HOP) {
              probs.push(carryLoud[0] ? 1 : 0);
              carry = 0;
              carryLoud = [];
            }
          }
          post({ type: 'vad', seq: msg.seq, probs });
          break;
        }
        case 'reset':
          carry = 0;
          carryLoud = [];
          break;
        case 'begin':
          utterances.set(msg.id, { loud: 0, last: '' });
          if (msg.preroll) feed(msg.id, msg.preroll, post);
          break;
        case 'feed':
          if (!utterances.has(msg.id)) post({ type: 'error', op: 'feed', id: msg.id, message: `no open utterance ${msg.id}` });
          else feed(msg.id, msg.samples, post);
          break;
        case 'end': {
          const u = utterances.get(msg.id);
          if (!u) post({ type: 'error', op: 'end', id: msg.id, seq: msg.seq, message: `end: no open utterance ${msg.id}` });
          else {
            utterances.delete(msg.id);
            post({ type: 'final', seq: msg.seq, id: msg.id, text: words(u.loud) + '.', stats: { audioMs: 1 } });
          }
          break;
        }
        case 'cancel':
          utterances.delete(msg.id);
          break;
        case 'release':
          post({ type: 'released', seq: msg.seq });
          exit(0);
          break;
      }
    });

    function feed(id, samples, post) {
      const u = utterances.get(id);
      for (const v of samples) if (Math.abs(v) > 0.1) u.loud++;
      const text = words(u.loud);
      if (text !== u.last) {
        u.last = text;
        post({ type: 'partial', id, text });
      }
    }

    const w = {
      received,
      crash: (code = 3221225477) => exit(code),
      post: (m) => port2.postMessage(m),
      stalled: false,
    };
    spawned.push(w);
    return {
      post: (msg, transfer) => port1.postMessage(msg, transfer),
      onMessage: (fn) => port1.on('message', fn),
      onExit: (fn) => exitFns.push(fn),
      kill: () => exit(null),
    };
  }

  return { spawn, spawned };
}

function words(loud) {
  const n = Math.floor(loud / 1000);
  return Array.from({ length: n }, (_, k) => `w${k + 1}`).join(' ');
}

const loud = (n) => new Float32Array(n).fill(0.5);
const quiet = (n) => new Float32Array(n);
const MODELS = { modelPaths: { encoder: 'e', decoder: 'd', joiner: 'j', tokens: 't', vad: 'v' }, chunk: 560 };

test('init forks once, resolves with the ready info and is idempotent', async () => {
  const h = fakeWorkerHarness();
  const client = new WorkerClient({ spawn: h.spawn });
  const [a, b] = await Promise.all([client.init(MODELS), client.init(MODELS)]);
  assert.deepStrictEqual(a, { hopSamples: HOP, numThreads: 4 });
  assert.strictEqual(a, b);
  assert.strictEqual(await client.init(MODELS), a);
  assert.strictEqual(h.spawned.length, 1);
  assert.strictEqual(h.spawned[0].received.filter((m) => m.type === 'init').length, 1);
  assert.deepStrictEqual(h.spawned[0].received[0].modelPaths, MODELS.modelPaths);
  assert.ok(client.ready);
  await client.release();
});

test('vadPush resolves per-hop flags in order and leaves the caller buffer intact', async () => {
  const h = fakeWorkerHarness();
  const client = new WorkerClient({ spawn: h.spawn });
  await client.init(MODELS);
  const chunk1 = new Float32Array(HOP * 2 + 100);
  chunk1.fill(0.5, HOP, HOP * 2); // hop 0 quiet, hop 1 loud, 100 quiet samples carried
  const chunk2 = loud(HOP - 100 + HOP);
  const [p1, p2] = await Promise.all([client.vadPush(chunk1), client.vadPush(chunk2)]);
  assert.deepStrictEqual(p1, [0, 1]);
  assert.deepStrictEqual(p2, [0, 1]); // carried hop starts with quiet samples
  assert.strictEqual(chunk1.length, HOP * 2 + 100, 'caller buffer was not detached');
  assert.ok(h.spawned[0].received.find((m) => m.type === 'audio').samples instanceof Float32Array);

  client.vadReset();
  assert.deepStrictEqual(await client.vadPush(loud(HOP)), [1]);
  await client.release();
});

test('begin / feed emit partials, end resolves the final text', async () => {
  const h = fakeWorkerHarness();
  const client = new WorkerClient({ spawn: h.spawn });
  await client.init(MODELS);
  const partials = [];
  client.on('partial', (p) => partials.push(p));

  const preroll = loud(1000);
  assert.strictEqual(client.begin('u1', preroll), true);
  assert.strictEqual(preroll.length, 1000, 'preroll was not detached');
  client.feed('u1', loud(500));
  client.feed('u1', loud(500));
  client.feed('u1', quiet(500));
  const text = await client.end('u1');
  assert.strictEqual(text, 'w1 w2.');
  assert.deepStrictEqual(partials, [
    { id: 'u1', text: 'w1' },
    { id: 'u1', text: 'w1 w2' },
  ]);

  client.begin('u2');
  client.feed('u2', loud(3000));
  const final = await client.endWithStats('u2');
  assert.strictEqual(final.text, 'w1 w2 w3.');
  assert.deepStrictEqual(final.stats, { audioMs: 1 });
  await client.release();
});

test('a request error rejects only that call', async () => {
  const h = fakeWorkerHarness();
  const client = new WorkerClient({ spawn: h.spawn });
  await client.init(MODELS);
  const errors = [];
  client.on('error', (e) => errors.push(e));
  await assert.rejects(client.end('nope'), (e) => e.op === 'end' && e.id === 'nope' && /no open utterance/.test(e.message));
  assert.ok(client.ready);
  assert.deepStrictEqual(errors, []);
  client.cancel('nope');
  assert.deepStrictEqual(await client.vadPush(loud(HOP)), [1]);
  await client.release();
});

test('an error that belongs to no call is reported as an error event', async () => {
  const h = fakeWorkerHarness();
  const client = new WorkerClient({ spawn: h.spawn });
  await client.init(MODELS);
  const got = new Promise((resolve) => client.once('error', resolve));
  client.feed('ghost', loud(10));
  const e = await got;
  assert.strictEqual(e.op, 'feed');
  assert.strictEqual(e.id, 'ghost');
  await client.release();
});

test('init failure rejects; the next init retries on the same worker', async () => {
  const h = fakeWorkerHarness({ failInitTimes: 1 });
  const client = new WorkerClient({ spawn: h.spawn });
  await assert.rejects(client.init(MODELS), /model not found/);
  assert.strictEqual(client.ready, false);
  await assert.rejects(client.vadPush(loud(HOP)), /not ready/);
  assert.strictEqual(client.feed('x', loud(10)), false);
  await client.init(MODELS);
  assert.ok(client.ready);
  assert.strictEqual(h.spawned.length, 1);
  await client.release();
});

test('a worker crash rejects pending calls, reports an error and restarts on next init', async () => {
  const h = fakeWorkerHarness();
  const client = new WorkerClient({ spawn: h.spawn });
  await client.init(MODELS);
  const errors = [];
  const exits = [];
  client.on('error', (e) => errors.push(e));
  client.on('exit', (e) => exits.push(e));

  client.begin('u1');
  h.spawned[0].post({ type: 'noop' }); // unknown types are ignored
  h.spawned[0].stalled = true;
  const pendingVad = client.vadPush(loud(HOP));
  const pendingEnd = client.end('u1');
  await new Promise((r) => setImmediate(r));
  h.spawned[0].crash(3221225477);

  await assert.rejects(pendingEnd, (e) => e.code === 3221225477 && /exited/.test(e.message));
  await assert.rejects(pendingVad, /exited/);
  assert.strictEqual(errors.length, 1);
  assert.match(errors[0].message, /speech worker exited \(code 3221225477\)/);
  assert.deepStrictEqual(exits, [{ code: 3221225477, expected: false }]);
  assert.strictEqual(client.ready, false);

  // While down: fire-and-forget calls are dropped, requests reject.
  assert.strictEqual(client.feed('u1', loud(10)), false);
  assert.strictEqual(client.begin('u2'), false);
  await assert.rejects(client.vadPush(loud(HOP)), /not running/);
  await assert.rejects(client.end('u1'), /not running/);

  await client.init(MODELS);
  assert.strictEqual(h.spawned.length, 2);
  assert.deepStrictEqual(await client.vadPush(loud(HOP)), [1]);
  await client.release();
});

test('a crash during init rejects init; the next init forks again', async () => {
  const h = fakeWorkerHarness();
  const spawn = (o) => {
    const t = h.spawn(o);
    if (h.spawned.length === 1) {
      const post = t.post;
      t.post = (msg, tr) => (msg.type === 'init' ? h.spawned[0].crash(1) : post(msg, tr));
    }
    return t;
  };
  const client = new WorkerClient({ spawn });
  client.on('error', () => {});
  await assert.rejects(client.init(MODELS), /exited \(code 1\)/);
  await client.init(MODELS);
  assert.strictEqual(h.spawned.length, 2);
  await client.release();
});

test('release waits for the exit, raises no error, and a later init forks fresh', async () => {
  const h = fakeWorkerHarness();
  const client = new WorkerClient({ spawn: h.spawn });
  const errors = [];
  const exits = [];
  client.on('error', (e) => errors.push(e));
  client.on('exit', (e) => exits.push(e));
  await client.init(MODELS);
  await client.release();
  assert.deepStrictEqual(exits, [{ code: 0, expected: true }]);
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(client.ready, false);
  await client.release(); // no-op when not running

  await client.init(MODELS);
  assert.strictEqual(h.spawned.length, 2);
  await client.release();
});

test('release kills a worker that does not exit', async () => {
  const h = fakeWorkerHarness();
  let killed = 0;
  const spawn = (o) => {
    const t = h.spawn(o);
    const post = t.post;
    t.post = (msg, tr) => (msg.type === 'release' ? undefined : post(msg, tr)); // never answers
    const kill = t.kill;
    t.kill = () => {
      killed++;
      kill();
    };
    return t;
  };
  const client = new WorkerClient({ spawn, releaseTimeoutMs: 20 });
  const errors = [];
  client.on('error', (e) => errors.push(e));
  await client.init(MODELS);
  await client.release();
  assert.strictEqual(killed, 1);
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(client._transport, null);
});
