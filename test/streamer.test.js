'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Streamer } = require('../src/speech/streamer');
const { cleanTranscript, trimRepeats } = require('../src/speech/text');
const { applyEdit } = require('../src/typing/diff');

const SR = 16000;
const HOP = 512;

// Fake engine: VAD says "speech" for loud hops; transcription returns one
// word per 0.5 s of loud audio ("w1 w2 …"), optionally slowed down.
function fakeEngine({ delayMs = 0, say = null } = {}) {
  let carry = new Float32Array(0);
  const calls = [];
  return {
    hopSamples: HOP,
    calls,
    async vadPush(chunk) {
      const all = new Float32Array(carry.length + chunk.length);
      all.set(carry);
      all.set(chunk, carry.length);
      const probs = [];
      let i = 0;
      for (; i + HOP <= all.length; i += HOP) probs.push(Math.abs(all[i]) > 0.1 ? 0.95 : 0.02);
      carry = all.slice(i);
      return probs;
    },
    async vadReset() {
      carry = new Float32Array(0);
    },
    async transcribe(audio, opts) {
      calls.push({ seconds: audio.length / SR, opts });
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (say) return say;
      let loud = 0;
      for (let i = 0; i < audio.length; i++) if (Math.abs(audio[i]) > 0.1) loud++;
      const n = Math.floor(loud / (SR / 2));
      return Array.from({ length: n }, (_, k) => `w${k + 1}`).join(' ');
    },
  };
}

const speech = (sec) => new Float32Array(Math.round(sec * SR)).fill(0.5);
const silence = (sec) => new Float32Array(Math.round(sec * SR));

async function feed(s, audio, chunkSec = 0.1) {
  const step = Math.round(chunkSec * SR);
  for (let i = 0; i < audio.length; i += step) s.pushAudio(audio.subarray(i, i + step));
  await s.idle();
}

function typedText(edits) {
  let t = '';
  for (const e of edits) t = applyEdit(t, e);
  return t;
}

function setup(opts) {
  const engine = fakeEngine(opts);
  const s = new Streamer({ engine });
  const edits = [];
  const wake = [];
  let speechEvents = 0;
  s.on('edit', (e) => edits.push(e));
  s.on('wake-text', (t) => wake.push(t));
  s.on('speech', () => speechEvents++);
  s.on('error', (e) => {
    throw e;
  });
  return { s, engine, edits, wake, speechCount: () => speechEvents };
}

test('streams interim edits then commits on silence', async () => {
  const { s, edits, speechCount } = setup();
  s.setMode('listen');
  await feed(s, speech(2));
  assert.ok(edits.length >= 2, 'interim edits while speaking');
  assert.ok(edits.every((e) => !e.isFinal));
  await feed(s, silence(1));
  const finals = edits.filter((e) => e.isFinal);
  assert.strictEqual(finals.length, 1);
  assert.strictEqual(typedText(edits), 'w1 w2 w3 w4');
  assert.ok(speechCount() > 0);
});

test('second utterance gets a leading space and the prompt carries context', async () => {
  const { s, edits, engine } = setup();
  s.setMode('listen');
  await feed(s, [speech(1), silence(1), speech(1), silence(1)].reduce(concat));
  assert.strictEqual(typedText(edits), 'w1 w2 w1 w2');
  assert.strictEqual(edits.filter((e) => e.isFinal).length, 2);
  assert.strictEqual(engine.calls.at(-1).opts.prompt, 'w1 w2');
});

test('ignores blips shorter than minSpeechMs', async () => {
  const { s, edits, engine } = setup();
  s.setMode('listen');
  await feed(s, [silence(0.5), speech(0.1), silence(1)].reduce(concat));
  assert.strictEqual(typedText(edits), '');
  assert.strictEqual(engine.calls.length, 0);
});

test('slow engine: still converges, never runs two transcriptions at once', async () => {
  const { s, edits, engine } = setup({ delayMs: 30 });
  let active = 0;
  let maxActive = 0;
  const orig = engine.transcribe;
  engine.transcribe = async (...a) => {
    maxActive = Math.max(maxActive, ++active);
    try {
      return await orig(...a);
    } finally {
      active--;
    }
  };
  s.setMode('listen');
  await feed(s, [speech(3), silence(1)].reduce(concat), 0.05);
  assert.strictEqual(maxActive, 1);
  assert.strictEqual(typedText(edits), 'w1 w2 w3 w4 w5 w6');
});

test('long utterances are split at the quietest point and stay contiguous', async () => {
  const { s, edits } = setup();
  s.setMode('listen');
  // 10 s speech, a short dip, 4 s speech: exceeds 12 s, so it splits at the dip.
  await feed(s, [speech(10), silence(0.3), speech(4), silence(1)].reduce(concat));
  const finals = edits.filter((e) => e.isFinal).length;
  assert.strictEqual(finals, 2);
  assert.strictEqual(typedText(edits), 'w1 w2 w3 w4 w5 w6 w7 w8 w9 w10 w11 w12 w13 w14 w15 w16 w17 w18 w19 w20 ' + 'w1 w2 w3 w4 w5 w6 w7 w8');
});

test('newSegment drops the in-progress utterance and confirms with isFinal', async () => {
  const { s, edits } = setup();
  s.setMode('listen');
  await feed(s, speech(1));
  const before = edits.length;
  s.newSegment();
  await feed(s, silence(1));
  const after = edits.slice(before);
  assert.deepStrictEqual(after, [{ truncate: 0, append: '', isFinal: true }]);
  // Next utterance starts fresh: no leading space.
  const mark = edits.length;
  await feed(s, [speech(1), silence(1)].reduce(concat));
  assert.strictEqual(typedText(edits.slice(mark)), 'w1 w2');
});

test('wake mode types nothing and reports the start of each utterance', async () => {
  const { s, edits, wake, engine } = setup();
  s.setWakeWords(['captain', 'bing bong']);
  s.setMode('wake');
  await feed(s, [speech(6), silence(1)].reduce(concat));
  assert.strictEqual(edits.length, 0);
  assert.strictEqual(wake.length, 1);
  assert.ok(engine.calls[0].seconds <= 4);
  assert.strictEqual(engine.calls[0].opts.prompt, 'captain, bing bong');
});

test('off stops everything', async () => {
  const { s, edits, engine } = setup();
  s.setMode('listen');
  s.setMode('off');
  await feed(s, [speech(1), silence(1)].reduce(concat));
  assert.strictEqual(edits.length, 0);
  assert.strictEqual(engine.calls.length, 0);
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

function concat(a, b) {
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

test('leaving listen mode commits the utterance in progress', async () => {
  const { s, edits } = setup({ delayMs: 20 });
  s.setMode('listen');
  await feed(s, speech(1.5));
  s.setMode('wake');
  await s.flushed();
  assert.strictEqual(typedText(edits), 'w1 w2 w3');
  assert.ok(edits.at(-1).isFinal);
});

test('sleep then wake keeps spacing; a focus change resets it', async () => {
  const { s, edits } = setup();
  s.setMode('listen');
  await feed(s, [speech(1), silence(1)].reduce(concat));
  s.setMode('wake');
  s.setMode('listen');
  await feed(s, [speech(1), silence(1)].reduce(concat));
  assert.strictEqual(typedText(edits), 'w1 w2 w1 w2');
  s.newSegment();
  const mark = edits.length;
  await feed(s, [speech(1), silence(1)].reduce(concat));
  assert.strictEqual(typedText(edits.slice(mark)), 'w1 w2');
});

test('a short utterance that only repeats the previous one is dropped as a prompt echo', async () => {
  const { s, edits } = setup({ say: 'Solved.' });
  s.setMode('listen');
  await feed(s, [speech(1), silence(1)].reduce(concat));
  assert.strictEqual(typedText(edits), 'Solved.');
  await feed(s, [speech(0.4), silence(1)].reduce(concat)); // a breath → echo
  assert.strictEqual(typedText(edits), 'Solved.');
  await feed(s, [speech(2), silence(1)].reduce(concat)); // really said again
  assert.strictEqual(typedText(edits), 'Solved. Solved.');
});
