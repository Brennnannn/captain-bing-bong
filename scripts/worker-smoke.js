'use strict';

// Smoke test for the Phase 1 speech worker (docs/nemotron-build-plan.md):
// forks src/speech/worker.js in a utilityProcess through WorkerClient, the
// way the app will, streams WAV clips through VAD + recognizer, and reports
// RTF, end-of-utterance drain time and whether the text matches a reference
// (e.g. the Phase 0 spike's --out JSON).
//
//   npx electron scripts/worker-smoke.js --model <exportDir> --vad <silero_vad.onnx>
//       --clips <dir> [--ref spike.json] [--chunk-ms 20] [--threads n] [--tail sec]
//
// Exits 0 when every clip matches the reference (or there is none).

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { WorkerClient } = require('../src/speech/worker-client');

function parseArgs(argv) {
  const opts = { chunkMs: 20 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase());
    opts[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  opts.chunkMs = Number(opts.chunkMs);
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

async function main(opts) {
  if (!opts.model || !opts.vad || !opts.clips) throw new Error('Give --model <exportDir> --vad <silero_vad.onnx> --clips <dir>');
  // Read WAVs in main with sherpa's reader (no external buffers under Electron).
  const sherpa = require('sherpa-onnx-node');
  const ref = opts.ref ? JSON.parse(fs.readFileSync(opts.ref, 'utf8')) : null;
  const client = new WorkerClient({ log: (level, msg, meta) => console.log(`[${level}] ${msg}${meta ? ' ' + JSON.stringify(meta) : ''}`) });
  client.on('error', (e) => console.error(`[client error] ${e.message}`));

  const t0 = performance.now();
  const info = await client.init({
    modelPaths: modelPaths(opts.model, opts.vad),
    chunk: 560,
    numThreads: opts.threads ? Number(opts.threads) : undefined,
    tailSec: opts.tail != null ? Number(opts.tail) : undefined,
  });
  console.log(`ready in ${(performance.now() - t0).toFixed(0)} ms: ${JSON.stringify(info)}`);

  const partials = new Map();
  client.on('partial', ({ id, text }) => partials.set(id, (partials.get(id) || 0) + 1));

  const wavs = fs.readdirSync(opts.clips).filter((n) => /\.wav$/i.test(n)).sort();
  const rows = [];
  for (const name of wavs) {
    const wave = sherpa.readWave(path.join(opts.clips, name), false);
    if (wave.sampleRate !== 16000) throw new Error(`${name}: ${wave.sampleRate} Hz, expected 16000`);
    const samples = wave.samples;
    const step = Math.round((16000 * opts.chunkMs) / 1000);
    const w0 = performance.now();
    client.vadReset();
    client.begin(name);
    const vadCalls = [];
    for (let off = 0; off < samples.length; off += step) {
      const chunk = samples.subarray(off, Math.min(off + step, samples.length));
      vadCalls.push(client.vadPush(chunk));
      client.feed(name, chunk);
    }
    const final = await client.endWithStats(name);
    const probs = (await Promise.all(vadCalls)).flat();
    const wallMs = performance.now() - w0;
    const expected = ref ? ref[name] : undefined;
    const match = expected === undefined ? null : final.text === String(expected).trim();
    const speechHops = probs.reduce((s, p) => s + p, 0);
    const onset = probs.indexOf(1);
    rows.push({ name, ...final.stats, wallMs, match, speechHops, hops: probs.length });
    console.log(
      `${match === null ? ' ' : match ? '=' : '≠'} ${name}: ${final.text}\n` +
        `    RTF ${final.stats.rtf.toFixed(3)} · drain ${final.stats.drainMs.toFixed(0)} ms · wall ${wallMs.toFixed(0)} ms for ${(final.stats.audioMs / 1000).toFixed(2)} s` +
        ` · ${partials.get(name) || 0} partials · VAD ${speechHops}/${probs.length} hops speech, onset ${onset < 0 ? 'none' : ((onset * 512) / 16).toFixed(0) + ' ms'}`,
    );
    if (match === false) console.log(`    expected: ${expected}`);
  }

  const audio = rows.reduce((s, r) => s + r.audioMs, 0);
  const busy = rows.reduce((s, r) => s + r.busyMs, 0);
  const tailMs = info.tailSec * 1000;
  const rtf = busy / (audio + rows.length * tailMs);
  const drain = rows.map((r) => r.drainMs).sort((a, b) => a - b);
  const matched = rows.filter((r) => r.match).length;
  console.log(
    `\n${rows.length} clips, ${(audio / 1000).toFixed(1)} s audio · overall RTF ${rtf.toFixed(3)} · ` +
      `drain median ${drain[drain.length >> 1].toFixed(0)} ms · ${ref ? `${matched}/${rows.length} match reference` : 'no reference'} · ` +
      `${app.isPackaged ? 'packed' : 'dev'} · worker pid ${info.pid}`,
  );

  // Crash handling against the real process: kill it, then init again.
  const crashed = new Promise((resolve) => client.once('exit', resolve));
  process.kill(info.pid);
  const exit = await crashed;
  const again = await client.init({ modelPaths: modelPaths(opts.model, opts.vad), chunk: 560 });
  console.log(`after kill (exit ${JSON.stringify(exit)}): re-init ok, new pid ${again.pid}`);

  await client.release();
  return !ref || matched === rows.length;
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
