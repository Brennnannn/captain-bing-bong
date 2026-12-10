'use strict';

// Phase 0 spike for the whisper.cpp → Nemotron migration (see
// docs/nemotron-build-plan.md). Streams WAV audio in 20 ms chunks through a
// sherpa-onnx OnlineRecognizer and reports partials, final text, real-time
// factor and time-to-first-partial. Kept for re-tuning later.
//
//   npx electron scripts/nemotron-spike.js --models <root> --chunk 560 --int8 --wav clip.wav
//   npx electron scripts/nemotron-spike.js --dir <exportDir> --clips <dir> --out hyp.json
//
// Model selection:
//   --dir <exportDir>   a sherpa-onnx export (encoder*.onnx, decoder*.onnx, joiner*.onnx, tokens.txt)
//   --models <root>     or a root holding exports named nemotron-<quant>-<chunk>ms, picked by:
//     --chunk <ms>      160 | 320 | 560 (default) | 1120
//     --int8            quant "int8" (shorthand for --quant int8; default quant is fp32)
//     --quant <name>    e.g. int8, int4, w8 — any nemotron-<name>-<chunk>ms folder
// Input:
//   --wav <file>        one clip, printing every partial with its timestamp
//   --clips <dir>       every *.wav in dir; scores WER if <dir>/refs.txt exists (see wer.js)
//   --out <file>        write { "<clip>.wav": "final text" } JSON (clips mode)
// Decoding:
//   --hotwords <file>   sherpa hotwords file (switches to modified_beam_search)
//   --wake <list>       comma-separated wake words ("captain,cap,bing bong"): tokenized
//                       against tokens.txt into a temp hotwords file (lower + Capitalized)
//   --hotwords-score n  default 1.5
//   --beam              modified_beam_search without hotwords
//   --paths <n>         beam width (maxActivePaths, default 4)
//   --blank-penalty <x> sherpa blankPenalty (subtracted from the blank logit)
//   --threads <n>       default min(4, cores/2)
//   --realtime          pace input at real time (wall-clock latency instead of max speed)
//   --lang <code>       stream language option (default en; never left unset)
//   --lead <sec>        silence fed before each clip (default 0)
// Process:
//   Under Electron the decode runs in a utilityProcess (as the app will);
//   --in-main runs it in the main process instead. Plain `node` also works.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const SAMPLE_RATE = 16000;
const HOP = 320; // 20 ms
const TAIL_SEC = 1.2; // silence fed after the clip so the last chunk + right context is encoded

function parseArgs(argv) {
  const start = argv.findIndex((a) => a.startsWith('--'));
  const args = start < 0 ? [] : argv.slice(start);
  const opts = { chunk: 560, quant: 'fp32', lang: 'en', hotwordsScore: 1.5 };
  const takes = new Set(['dir', 'models', 'chunk', 'quant', 'wav', 'clips', 'out', 'hotwords', 'wake', 'hotwords-score', 'threads', 'lang', 'lead', 'paths', 'blank-penalty']);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    if (takes.has(key)) opts[key.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = args[++i];
    else opts[key.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = true;
  }
  if (opts.int8) opts.quant = 'int8';
  opts.chunk = Number(opts.chunk);
  opts.threads = Number(opts.threads) || Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));
  opts.hotwordsScore = Number(opts.hotwordsScore);
  return opts;
}

function resolveModelDir(opts) {
  if (opts.dir) return path.resolve(opts.dir);
  if (!opts.models) throw new Error('Give --dir <exportDir> or --models <root>');
  return path.resolve(opts.models, `nemotron-${opts.quant}-${opts.chunk}ms`);
}

function modelFiles(dir) {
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
  };
}

/**
 * Split text into the model's SentencePiece tokens (fewest pieces per word;
 * no scores ship with the export). sherpa's text hotword encoding needs a
 * bpe.vocab we don't have, but it accepts pre-tokenized lines.
 */
function tokenize(text, vocab) {
  const out = [];
  for (const word of text.trim().split(/\s+/)) {
    const w = '▁' + word;
    const best = [[]]; // best[i] = pieces covering w.slice(0, i)
    for (let i = 1; i <= w.length; i++) {
      for (let j = Math.max(0, i - 24); j < i; j++) {
        if (best[j] && vocab.has(w.slice(j, i)) && (!best[i] || best[j].length + 1 < best[i].length)) best[i] = [...best[j], w.slice(j, i)];
      }
    }
    if (!best[w.length]) throw new Error(`Cannot tokenize "${word}"`);
    out.push(...best[w.length]);
  }
  return out;
}

function writeWakeHotwords(words, tokensFile) {
  const vocab = new Set(fs.readFileSync(tokensFile, 'utf8').split(/\r?\n/).map((l) => l.slice(0, l.lastIndexOf(' '))));
  const lines = new Set();
  for (const phrase of words.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean)) {
    const cap = phrase.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
    for (const v of [phrase, cap]) lines.add(tokenize(v, vocab).join(' '));
  }
  const file = path.join(os.tmpdir(), `nemotron-wake-${process.pid}.txt`);
  fs.writeFileSync(file, [...lines].join('\n') + '\n');
  return { file, lines: [...lines] };
}

function createRecognizer(sherpa, dir, opts) {
  const files = modelFiles(dir);
  if (opts.wake) {
    const hw = writeWakeHotwords(opts.wake, files.tokens);
    opts.hotwords = hw.file;
    opts.hotwordLines = hw.lines;
  }
  const beam = Boolean(opts.hotwords || opts.beam);
  const config = {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 128 },
    modelConfig: {
      transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
      tokens: files.tokens,
      numThreads: opts.threads,
      provider: 'cpu',
      debug: opts.debug ? 1 : 0,
    },
    decodingMethod: beam ? 'modified_beam_search' : 'greedy_search',
    maxActivePaths: Number(opts.paths || 4),
    enableEndpoint: 0,
  };
  if (opts.blankPenalty != null) config.blankPenalty = Number(opts.blankPenalty);
  if (opts.hotwords) {
    config.hotwordsFile = path.resolve(opts.hotwords);
    config.hotwordsScore = opts.hotwordsScore;
  }
  const t0 = performance.now();
  const recognizer = new sherpa.OnlineRecognizer(config);
  return { recognizer, files, loadMs: performance.now() - t0, decodingMethod: config.decodingMethod };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Stream one clip; returns timings, partials and the final text. */
async function decodeClip(recognizer, samples, sampleRate, { realtime = false, lang = 'en', onPartial, leadSec = 0 } = {}) {
  const stream = recognizer.createStream();
  stream.setOption('language', lang);
  if (leadSec > 0) stream.acceptWaveform({ samples: new Float32Array(Math.round(sampleRate * leadSec)), sampleRate });
  const hop = Math.round((HOP * sampleRate) / SAMPLE_RATE);
  const audioMs = (samples.length / sampleRate) * 1000;
  const partials = [];
  let last = '';
  let busyMs = 0; // wall time spent in accept/decode (excludes realtime pacing)
  const t0 = performance.now();

  const pump = (atAudioMs) => {
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    const text = recognizer.getResult(stream).text;
    if (text !== last) {
      last = text;
      const p = { audioMs: atAudioMs, wallMs: performance.now() - t0, text };
      partials.push(p);
      if (onPartial) onPartial(p);
    }
  };

  for (let off = 0; off < samples.length; off += hop) {
    const b0 = performance.now();
    stream.acceptWaveform({ samples: samples.subarray(off, Math.min(off + hop, samples.length)), sampleRate });
    pump(Math.min(((off + hop) / sampleRate) * 1000, audioMs));
    busyMs += performance.now() - b0;
    if (realtime) {
      const due = ((off + hop) / sampleRate) * 1000 - (performance.now() - t0);
      if (due > 0) await sleep(due);
    }
  }
  // Tail: silence so the last chunk (plus right context) gets encoded, then drain.
  const b0 = performance.now();
  const tail = Math.round(sampleRate * TAIL_SEC);
  stream.acceptWaveform({ samples: new Float32Array(tail), sampleRate });
  stream.inputFinished();
  pump(audioMs);
  busyMs += performance.now() - b0;
  const final = recognizer.getResult(stream);

  const firstPartial = partials.find((p) => p.text.trim());
  return {
    audioMs,
    busyMs,
    rtf: busyMs / (audioMs + TAIL_SEC * 1000), // the padding is encoded too
    firstPartialAudioMs: firstPartial ? firstPartial.audioMs : null,
    firstPartialWallMs: firstPartial ? firstPartial.wallMs : null,
    speechOnsetMs: speechOnset(samples, sampleRate),
    partials,
    text: final.text,
    finalWallMs: performance.now() - t0,
  };
}

/** 2 s of quiet noise, for warming the recognizer up. */
function warmupAudio() {
  const a = new Float32Array(2 * SAMPLE_RATE);
  for (let i = 0; i < a.length; i++) a[i] = (Math.random() - 0.5) * 0.002;
  return a;
}

/** Rough speech onset: first 20 ms frame whose RMS clears a fixed floor. */
function speechOnset(samples, sampleRate) {
  const hop = Math.round(0.02 * sampleRate);
  for (let off = 0; off + hop <= samples.length; off += hop) {
    let sum = 0;
    for (let i = off; i < off + hop; i++) sum += samples[i] * samples[i];
    if (Math.sqrt(sum / hop) > 0.02) return (off / sampleRate) * 1000;
  }
  return null;
}

async function run(opts, log) {
  const sherpa = require('sherpa-onnx-node');
  const dir = resolveModelDir(opts);
  const { recognizer, loadMs, decodingMethod } = createRecognizer(sherpa, dir, opts);
  const summary = { dir, chunk: opts.chunk, threads: opts.threads, decodingMethod, loadMs, process: processKind(), clips: [] };
  log(`model ${dir}`);
  if (opts.hotwordLines) log(`hotwords: ${opts.hotwordLines.join(' | ')} (score ${opts.hotwordsScore})`);
  // Warm-up: the first decodes allocate and pick kernels; the app keeps one recognizer warm.
  const w0 = performance.now();
  await decodeClip(recognizer, warmupAudio(), SAMPLE_RATE, { lang: opts.lang });
  summary.warmupMs = performance.now() - w0;
  log(`loaded in ${loadMs.toFixed(0)} ms (warm-up ${summary.warmupMs.toFixed(0)} ms) · ${decodingMethod} · ${opts.threads} threads · ${summary.process}`);

  const wavs = opts.wav
    ? [path.resolve(opts.wav)]
    : opts.clips
      ? fs.readdirSync(opts.clips).filter((n) => /\.wav$/i.test(n)).sort().map((n) => path.resolve(opts.clips, n))
      : [path.join(dir, 'test_wavs', 'en.wav')].filter((f) => fs.existsSync(f));
  if (!wavs.length) throw new Error('Give --wav <file> or --clips <dir>');

  const hyps = {};
  for (const file of wavs) {
    const wave = sherpa.readWave(file, false); // Electron forbids external (off-heap) buffers
    const verbose = wavs.length === 1;
    if (verbose) log(`\n${path.basename(file)} (${(wave.samples.length / wave.sampleRate).toFixed(2)} s @ ${wave.sampleRate} Hz)`);
    const r = await decodeClip(recognizer, wave.samples, wave.sampleRate, {
      realtime: opts.realtime,
      lang: opts.lang,
      leadSec: Number(opts.lead) || 0,
      onPartial: verbose ? (p) => log(`  [${(p.audioMs / 1000).toFixed(2)}s audio | ${(p.wallMs / 1000).toFixed(2)}s wall] ${p.text}`) : null,
    });
    hyps[path.basename(file)] = r.text;
    const ttfp = r.firstPartialAudioMs == null ? 'n/a' : `${(r.firstPartialAudioMs / 1000).toFixed(2)}s audio`;
    const onset = r.speechOnsetMs == null ? '' : ` (onset ${(r.speechOnsetMs / 1000).toFixed(2)}s)`;
    log(`${verbose ? '\nfinal: ' : path.basename(file) + ': '}${r.text}`);
    log(`  RTF ${r.rtf.toFixed(3)} · first partial at ${ttfp}${onset}${opts.realtime ? ` · ${(r.firstPartialWallMs / 1000).toFixed(2)}s wall` : ''}`);
    summary.clips.push({ file: path.basename(file), ...r, partials: verbose ? r.partials : r.partials.length });
  }

  const audio = summary.clips.reduce((s, c) => s + c.audioMs, 0);
  const busy = summary.clips.reduce((s, c) => s + c.busyMs, 0);
  summary.rtf = busy / (audio + summary.clips.length * TAIL_SEC * 1000);
  log(`\noverall RTF ${summary.rtf.toFixed(3)} over ${(audio / 1000).toFixed(1)} s of audio`);

  if (opts.out) fs.writeFileSync(path.resolve(opts.out), JSON.stringify(hyps, null, 2));
  if (opts.clips && fs.existsSync(path.join(opts.clips, 'refs.txt'))) {
    const { readRefs, score } = require('./wer');
    const s = score(readRefs(opts.clips), hyps);
    summary.wer = s.wer;
    log(`WER ${(s.wer * 100).toFixed(2)}% (${s.errors}/${s.words} words, ${s.rows.length} clips)`);
  }
  return summary;
}

function processKind() {
  if (process.parentPort) return 'utilityProcess';
  if (process.versions.electron) return `electron ${process.type || 'main'}`;
  return 'node';
}

// ---- entry points ---------------------------------------------------------

const opts = parseArgs(process.argv);

if (process.parentPort) {
  // Child: inside Electron's utilityProcess.
  run(opts, (s) => console.log(s))
    .then((summary) => process.parentPort.postMessage({ ok: true, summary: { ...summary, clips: summary.clips.length } }))
    .catch((error) => process.parentPort.postMessage({ ok: false, error: String((error && error.stack) || error) }))
    .finally(() => setTimeout(() => process.exit(0), 50));
} else if (process.versions.electron && process.type === 'browser' && !opts.inMain) {
  const { app, utilityProcess } = require('electron');
  app.whenReady().then(() => {
    const child = utilityProcess.fork(__filename, process.argv.slice(process.argv.findIndex((a) => a.startsWith('--'))), {
      stdio: 'pipe',
      serviceName: 'nemotron-spike',
    });
    child.stdout.on('data', (d) => process.stdout.write(d));
    child.stderr.on('data', (d) => process.stderr.write(d));
    let code = 1;
    child.on('message', (m) => {
      if (m.ok) {
        console.log(`[main] utilityProcess pid ${child.pid} finished: ${m.summary.clips} clip(s), RTF ${m.summary.rtf.toFixed(3)}, load ${m.summary.loadMs.toFixed(0)} ms`);
        code = 0;
      } else console.error(`[main] utilityProcess failed: ${m.error}`);
    });
    child.on('exit', (c) => {
      if (c && code === 0) code = c;
      app.exit(code);
    });
  });
  app.on('window-all-closed', () => {});
} else {
  // Plain node, or Electron main with --in-main.
  const done = (code) => (process.versions.electron ? require('electron').app.exit(code) : process.exit(code));
  const go = () =>
    run(opts, (s) => console.log(s))
      .then(() => done(0))
      .catch((error) => {
        console.error(error);
        done(1);
      });
  if (process.versions.electron) require('electron').app.whenReady().then(go);
  else go();
}

module.exports = { decodeClip, createRecognizer, modelFiles, parseArgs };
