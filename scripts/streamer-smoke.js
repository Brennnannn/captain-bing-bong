'use strict';

// Smoke test for Phase 3 (docs/nemotron-build-plan.md): the real engine
// (speech worker + Nemotron + Silero) driven by the real Streamer, with WAV
// clips in place of the mic and the typing edits applied to a string instead
// of the keyboard. Each clip is a fresh text field (newSegment) followed by
// trailing silence, so every utterance gets committed.
//
//   npx electron scripts/streamer-smoke.js --model <exportDir> --vad <silero_vad.onnx>
//       --clips <dir> [--ref spike.json] [--realtime] [--tail-silence 1.5]
//       [--preroll-ms n] [--end-silence-ms n]   (override STREAM settings)
//
// --realtime paces 20 ms chunks at wall-clock speed, as the mic would, and
// reports latency (speech onset → first typed text, speech end → commit).
// Without it, audio is pushed as fast as the worker takes it.

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { createEngine } = require('../src/speech/engine');
const { Streamer } = require('../src/speech/streamer');
const { applyEdit } = require('../src/typing/diff');
const { wer, readRefs } = require('./wer');

const SR = 16000;
const STEP = 320; // 20 ms

function parseArgs(argv) {
  const opts = { tailSilence: 1.5 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase());
    opts[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  opts.tailSilence = Number(opts.tailSilence);
  return opts;
}

function modelPaths(dir, vad) {
  const names = fs.readdirSync(dir);
  const pick = (re) => {
    const hits = names.filter((n) => re.test(n));
    if (hits.length !== 1) throw new Error(`Expected one ${re} in ${dir}, found ${hits.join(', ') || 'none'}`);
    return path.join(dir, hits[0]);
  };
  return {
    encoder: pick(/^encoder.*\.onnx$/),
    decoder: pick(/^decoder.*\.onnx$/),
    joiner: pick(/^joiner.*\.onnx$/),
    tokens: pick(/^tokens\.txt$/),
    vad: path.resolve(vad),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[xs.length >> 1] : NaN);

async function main(opts) {
  if (!opts.model || !opts.vad || !opts.clips) throw new Error('Give --model <exportDir> --vad <silero_vad.onnx> --clips <dir>');
  const sherpa = require('sherpa-onnx-node');
  const ref = opts.ref ? JSON.parse(fs.readFileSync(opts.ref, 'utf8')) : null;
  let refs = {};
  try {
    refs = readRefs(opts.clips);
  } catch {}

  const t0 = performance.now();
  const engine = await createEngine({ modelPaths: modelPaths(opts.model, opts.vad) });
  console.log(`engine ready in ${(performance.now() - t0).toFixed(0)} ms (${engine.variant}, hop ${engine.hopSamples})`);
  engine.on('error', (e) => console.error(`[engine error] ${e.message}`));

  const params = {};
  if (opts.prerollMs) params.prerollMs = Number(opts.prerollMs);
  if (opts.endSilenceMs) params.endSilenceMs = Number(opts.endSilenceMs);
  const streamer = new Streamer({ engine, params });
  let typed = '';
  let firstTextAt = null;
  const commits = [];
  streamer.on('edit', (e) => {
    typed = applyEdit(typed, e);
    if (firstTextAt == null && e.append) firstTextAt = performance.now();
    if (e.isFinal) commits.push(performance.now());
  });
  let lastSpeechAt = null;
  let firstSpeechAt = null;
  streamer.on('speech', () => {
    lastSpeechAt = performance.now();
    if (firstSpeechAt == null) firstSpeechAt = lastSpeechAt;
  });
  streamer.on('error', (e) => console.error(`[streamer error] ${e.message}`));
  streamer.setMode('listen');

  const wavs = fs.readdirSync(opts.clips).filter((n) => /\.wav$/i.test(n)).sort();
  const rows = [];
  for (const name of wavs) {
    const wave = sherpa.readWave(path.join(opts.clips, name), false);
    if (wave.sampleRate !== SR) throw new Error(`${name}: ${wave.sampleRate} Hz, expected ${SR}`);
    const audio = new Float32Array(wave.samples.length + Math.round(opts.tailSilence * SR));
    audio.set(wave.samples);

    streamer.newSegment();
    await streamer.idle();
    typed = '';
    firstTextAt = firstSpeechAt = lastSpeechAt = null;
    commits.length = 0;
    let speechEndAt = null;

    const start = performance.now();
    for (let off = 0, n = 0; off < audio.length; off += STEP, n++) {
      if (opts.realtime) {
        const due = start + (n * STEP * 1000) / SR;
        if (due > performance.now()) await sleep(due - performance.now());
      }
      streamer.pushAudio(audio.subarray(off, Math.min(off + STEP, audio.length)));
      if (off >= wave.samples.length && speechEndAt == null) speechEndAt = lastSpeechAt;
      if (!opts.realtime) await streamer.ingest;
    }
    await streamer.idle();

    const text = typed.trim();
    const expected = ref ? String(ref[name] ?? '').trim() : null;
    const row = {
      name,
      text,
      match: expected == null ? null : text === expected,
      wer: refs[name] != null ? wer(refs[name], text) : null,
      onsetToText: firstSpeechAt && firstTextAt ? firstTextAt - firstSpeechAt : null,
      endToCommit: speechEndAt && commits.length ? commits.at(-1) - speechEndAt : null,
      commits: commits.length,
    };
    rows.push(row);
    const lat = opts.realtime
      ? ` · first text ${row.onsetToText == null ? '–' : row.onsetToText.toFixed(0) + ' ms'} after speech · commit ${row.endToCommit == null ? '–' : row.endToCommit.toFixed(0) + ' ms'} after it ends`
      : '';
    console.log(`${row.match == null ? ' ' : row.match ? '=' : '≠'} ${name}: ${text}\n    ${row.commits} utterance(s)${row.wer != null ? ` · WER ${((row.wer.errors / Math.max(1, row.wer.words)) * 100).toFixed(1)}%` : ''}${lat}`);
    if (row.match === false) console.log(`    one stream: ${expected}`);
  }

  const matched = rows.filter((r) => r.match).length;
  let line = `\n${rows.length} clips · ${ref ? `${matched}/${rows.length} identical to one-stream reference` : 'no reference'}`;
  const scored = rows.filter((r) => r.wer);
  if (scored.length) {
    const errs = scored.reduce((s, r) => s + r.wer.errors, 0);
    const words = scored.reduce((s, r) => s + r.wer.words, 0);
    line += ` · WER ${((errs / words) * 100).toFixed(1)}% (${errs}/${words})`;
  }
  if (opts.realtime) {
    line += ` · median first text ${median(rows.map((r) => r.onsetToText).filter((x) => x != null)).toFixed(0)} ms` +
      ` · median commit ${median(rows.map((r) => r.endToCommit).filter((x) => x != null)).toFixed(0)} ms after speech ends`;
  }
  console.log(line);

  streamer.setMode('off');
  await streamer.idle();
  await engine.release();
  return true;
}

app.whenReady().then(() =>
  main(parseArgs(process.argv.slice(1)))
    .then((ok) => app.exit(ok ? 0 : 2))
    .catch((error) => {
      console.error(error);
      app.exit(1);
    }),
);
app.on('window-all-closed', () => {});
