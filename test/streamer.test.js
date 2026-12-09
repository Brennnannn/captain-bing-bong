'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Streamer } = require('../src/speech/streamer');
const { cleanTranscript, trimRepeats } = require('../src/speech/text');
const { applyEdit } = require('../src/typing/diff');

const SR = 16000;
const HOP = 512;

const words = (n) => Array.from({ length: n }, (_, k) => `w${k + 1}`).join(' ');

// Fake streaming engine. VAD says 1 for loud hops. Each utterance stream's
// text is one word per `wordSec` of loud audio fed so far; partials are
// emitted asynchronously (like the worker's messages) whenever that changes,
// and end() resolves to the same text, optionally after a delay.
function fakeEngine({ endDelayMs = 0, wordSec = 0.5, failEnd = false } = {}) {
  const e = new EventEmitter();
  let carry = new Float32Array(0);
  const streams = new Map(); // id -> { loud, n }
  e.hopSamples = HOP;
  e.calls = [];

  const add = (id, samples) => {
    const u = streams.get(id);
    if (!u) return;
    for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > 0.1) u.loud++;
    const n = Math.floor(u.loud / (SR * wordSec));
    if (n === u.n) return;
    u.n = n;
    const text = words(n);
    Promise.resolve().then(() => e.emit('partial', { id, text }));
  };

  e.vadPush = async (chunk) => {
    const all = new Float32Array(carry.length + chunk.length);
    all.set(carry);
    all.set(chunk, carry.length);
    const probs = [];
    let i = 0;
    for (; i + HOP <= all.length; i += HOP) probs.push(Math.abs(all[i]) > 0.1 ? 1 : 0);
    carry = all.slice(i);
    return probs;
  };
  e.vadReset = async () => {
    carry = new Float32Array(0);
  };
  e.begin = (id, preroll) => {
    e.calls.push(['begin', id, preroll ? preroll.length : 0]);
    streams.set(id, { loud: 0, n: 0, fed: 0 });
    if (preroll) add(id, preroll);
  };
  e.feed = (id, samples) => {
    const u = streams.get(id);
    if (u) u.fed += samples.length;
    add(id, samples);
  };
  e.cancel = (id) => {
    e.calls.push(['cancel', id]);
    streams.delete(id);
  };
  e.end = async (id) => {
    e.calls.push(['end', id]);
    const u = streams.get(id);
    streams.delete(id);
    if (endDelayMs) await new Promise((r) => setTimeout(r, endDelayMs));
    if (failEnd) throw new Error('speech worker exited (code 1)');
    return words(u ? u.n : 0);
  };
  e.ops = (op) => e.calls.filter((c) => c[0] === op);
  return e;
}

const speech = (sec) => new Float32Array(Math.round(sec * SR)).fill(0.5);
const silence = (sec) => new Float32Array(Math.round(sec * SR));
const tick = () => new Promise((r) => setImmediate(r));

function concat(...parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function feed(s, audio, chunkSec = 0.1) {
  const step = Math.round(chunkSec * SR);
  for (let i = 0; i < audio.length; i += step) {
    s.pushAudio(audio.subarray(i, i + step));
    await tick(); // let partials arrive between chunks, as they would live
  }
  await s.idle();
  await tick();
  await s.idle();
}

function typedText(edits) {
  let t = '';
  for (const e of edits) t = applyEdit(t, e);
  return t;
}

function setup(opts = {}, params = {}) {
  const engine = fakeEngine(opts);
  const s = new Streamer({ engine, params });
  const edits = [];
  const errors = [];
  let speechEvents = 0;
  s.on('edit', (e) => edits.push(e));
  s.on('speech', () => speechEvents++);
  s.on('error', (e) => errors.push(e));
  return { s, engine, edits, errors, speechCount: () => speechEvents };
}

test('types partials while speaking, then commits on silence', async () => {
  const { s, engine, edits, errors, speechCount } = setup();
  s.setMode('listen');
  await feed(s, speech(2));
  assert.ok(edits.length >= 3, 'a partial edit per new word');
  assert.ok(edits.every((e) => !e.isFinal));
  assert.strictEqual(typedText(edits), 'w1 w2 w3 w4');
  await feed(s, silence(1));
  assert.strictEqual(edits.filter((e) => e.isFinal).length, 1);
  assert.strictEqual(typedText(edits), 'w1 w2 w3 w4');
  assert.deepStrictEqual(
    engine.calls.map((c) => c.slice(0, 2)),
    [
      ['begin', 1],
      ['end', 1],
    ]
  );
  assert.ok(engine.calls[0][2] > 0, 'the stream opens with the preroll');
  assert.ok(speechCount() > 0);
  assert.deepStrictEqual(errors, []);
});

test('the second utterance gets a leading space', async () => {
  const { s, edits } = setup();
  s.setMode('listen');
  await feed(s, concat(speech(1), silence(1), speech(1), silence(1)));
  assert.strictEqual(typedText(edits), 'w1 w2 w1 w2');
  assert.strictEqual(edits.filter((e) => e.isFinal).length, 2);
});

test('blips shorter than minSpeechMs are cancelled and type nothing', async () => {
  const { s, engine, edits } = setup({ wordSec: 0.05 });
  s.setMode('listen');
  await feed(s, concat(silence(0.5), speech(0.1), silence(1)));
  assert.strictEqual(edits.length, 0);
  assert.deepStrictEqual(engine.ops('cancel').length, 1);
  assert.deepStrictEqual(engine.ops('end'), []);
});

test('partials are held back until there has been enough speech', async () => {
  const { s, edits } = setup({ wordSec: 0.05 });
  s.setMode('listen');
  await feed(s, speech(0.15));
  assert.strictEqual(edits.length, 0, 'a partial exists, but only ~150 ms of speech');
  await feed(s, speech(0.3));
  assert.ok(typedText(edits).startsWith('w1 w2'), 'typed once past minSpeechMs');
});

test('a slow final: the next utterance waits for it', async () => {
  const { s, edits } = setup({ endDelayMs: 300 });
  s.setMode('listen');
  await feed(s, concat(speech(1), silence(0.7), speech(1.5), silence(1)));
  assert.strictEqual(typedText(edits), 'w1 w2 w1 w2 w3');
  const firstFinal = edits.findIndex((e) => e.isFinal);
  let t = '';
  edits.slice(0, firstFinal + 1).forEach((e) => {
    t = applyEdit(t, e);
    assert.ok('w1 w2'.startsWith(t), `only the first utterance before its final, got "${t}"`);
  });
});

test('long utterances end at the first pause after maxUtteranceSec', async () => {
  const { s, engine, edits } = setup({}, { maxUtteranceSec: 2, hardMaxUtteranceSec: 10 });
  s.setMode('listen');
  // A 0.2 s dip is far shorter than endSilenceMs, but past 2 s it's a cut.
  await feed(s, concat(speech(2.5), silence(0.2), speech(1), silence(1)));
  assert.strictEqual(edits.filter((e) => e.isFinal).length, 2);
  assert.strictEqual(typedText(edits), 'w1 w2 w3 w4 w5 w1 w2');
  assert.strictEqual(engine.ops('end').length, 2);
});

test('with no pause, an utterance is cut at hardMaxUtteranceSec and goes on in a new stream', async () => {
  const { s, engine, edits } = setup({}, { maxUtteranceSec: 2, hardMaxUtteranceSec: 3 });
  s.setMode('listen');
  await feed(s, concat(speech(5), silence(1)));
  assert.strictEqual(edits.filter((e) => e.isFinal).length, 2);
  assert.strictEqual(typedText(edits), 'w1 w2 w3 w4 w5 w6 w1 w2 w3 w4');
  const begins = engine.ops('begin');
  assert.strictEqual(begins.length, 2);
  assert.strictEqual(begins[1][2], 0, 'no preroll: the audio before the cut went to the first stream');
});

test('newSegment cancels the utterance in progress and confirms with isFinal', async () => {
  const { s, engine, edits } = setup();
  s.setMode('listen');
  await feed(s, speech(1));
  const before = edits.length;
  s.newSegment();
  await feed(s, silence(1));
  assert.deepStrictEqual(edits.slice(before), [{ truncate: 0, append: '', isFinal: true }]);
  // (The VAD's leftover hop may open a blip after it, which is cancelled too.)
  assert.deepStrictEqual(engine.ops('cancel')[0], ['cancel', 1]);
  assert.deepStrictEqual(engine.ops('end'), []);
  // Next utterance starts fresh: no leading space.
  const mark = edits.length;
  await feed(s, concat(speech(1), silence(1)));
  assert.strictEqual(typedText(edits.slice(mark)), 'w1 w2');
});

test('late partials for a cancelled or finished utterance are dropped', async () => {
  const { s, engine, edits } = setup();
  s.setMode('listen');
  await feed(s, concat(speech(1), silence(1)));
  const n = edits.length;
  engine.emit('partial', { id: 1, text: 'w1 w2 late' });
  engine.emit('partial', { id: 99, text: 'nobody' });
  await s.idle();
  assert.strictEqual(edits.length, n);
});

test('off mid-utterance cancels it and stops everything', async () => {
  const { s, engine, edits } = setup();
  s.setMode('listen');
  await feed(s, speech(1));
  s.setMode('off');
  await feed(s, concat(speech(1), silence(1)));
  assert.deepStrictEqual(engine.ops('cancel'), [['cancel', 1]]);
  assert.deepStrictEqual(engine.ops('end'), []);
  assert.strictEqual(engine.ops('begin').length, 1);
  assert.ok(edits.every((e) => !e.isFinal));
});

test('standby commits the utterance in progress and ignores audio', async () => {
  const { s, engine, edits } = setup({ endDelayMs: 20 });
  s.setMode('listen');
  await feed(s, speech(1.5));
  s.setMode('standby');
  await s.flushed();
  assert.strictEqual(typedText(edits), 'w1 w2 w3');
  assert.ok(edits.at(-1).isFinal);
  await feed(s, concat(speech(1), silence(1)));
  assert.strictEqual(engine.ops('begin').length, 1, 'no new stream in standby');
});

test('standby then listen keeps spacing; a focus change resets it', async () => {
  const { s, edits } = setup();
  s.setMode('listen');
  await feed(s, concat(speech(1), silence(1)));
  s.setMode('standby');
  s.setMode('listen');
  await feed(s, concat(speech(1), silence(1)));
  assert.strictEqual(typedText(edits), 'w1 w2 w1 w2');
  s.newSegment();
  const mark = edits.length;
  await feed(s, concat(speech(1), silence(1)));
  assert.strictEqual(typedText(edits.slice(mark)), 'w1 w2');
});

test('a failed final keeps what was typed and the queue keeps going', async () => {
  const { s, engine, edits, errors } = setup({ failEnd: true });
  s.setMode('listen');
  await feed(s, concat(speech(1), silence(1)));
  assert.strictEqual(errors.length, 1);
  assert.strictEqual(typedText(edits), 'w1 w2');
  assert.ok(edits.at(-1).isFinal);
  await feed(s, concat(speech(1), silence(1)));
  assert.strictEqual(typedText(edits), 'w1 w2 w1 w2');
  assert.strictEqual(engine.ops('end').length, 2);
});

test('transcript cleanup', () => {
  assert.strictEqual(cleanTranscript(' [BLANK_AUDIO] '), '');
  assert.strictEqual(cleanTranscript(' Hello (music) there. '), 'Hello there.');
  assert.strictEqual(cleanTranscript(' So I was thinking...'), 'So I was thinking');
  assert.strictEqual(cleanTranscript('...and then we left.'), 'and then we left.');
  assert.strictEqual(cleanTranscript('I think… maybe tomorrow'), 'I think maybe tomorrow');
  assert.strictEqual(cleanTranscript(' ... '), '');
  assert.strictEqual(
    trimRepeats('Ahoy there. Captain is listening. Ahoy there. Captain is listening.'),
    'Ahoy there. Captain is listening.'
  );
  assert.strictEqual(trimRepeats('thank you thank you thank you thank you'), 'thank you');
  assert.strictEqual(trimRepeats('that is very very good'), 'that is very very good');
  assert.strictEqual(trimRepeats('Solved. Solved. Solved. Solved. Now the next part.'), 'Solved. Now the next part.');
  assert.strictEqual(trimRepeats('no no, not that one'), 'no no, not that one');
  assert.strictEqual(trimRepeats('I went to the store, the store, the store today'), 'I went to the store today');
});
