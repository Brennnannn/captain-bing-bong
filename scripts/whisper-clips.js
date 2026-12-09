'use strict';

// Whisper side of the Phase 0 clip comparison: runs the current engine
// (createEngine().transcribe, same settings as the app) over a clips dir.
//
//   npx electron scripts/whisper-clips.js --clips D:/cbb-scratch/clips --out whisper.json
//
// Writes { "<clip>.wav": text } for the whole clip with no prompt (how a
// first utterance in listen mode is transcribed), and <out>-wake.json with
// the first wakeWindowSec transcribed with the wake-word prompt (how wake
// mode listens). Models come from the app's <userData>/models.

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

app.setPath('userData', path.join(app.getPath('temp'), 'cbb-whisper-clips'));

/** 16-bit PCM mono 16 kHz WAV → Float32Array (what record-clips.js writes). */
function readWav(file) {
  const b = fs.readFileSync(file);
  let off = 12;
  let fmt = null;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { channels: b.readUInt16LE(off + 10), rate: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
    if (id === 'data') {
      if (!fmt || fmt.channels !== 1 || fmt.rate !== 16000 || fmt.bits !== 16) throw new Error(`${file}: need 16 kHz mono 16-bit`);
      const n = size / 2;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = b.readInt16LE(off + 8 + i * 2) / 32768;
      return out;
    }
    off += 8 + size + (size & 1);
  }
  throw new Error(`${file}: no data chunk`);
}

app.whenReady().then(async () => {
  try {
    const { createEngine } = require('../src/speech/engine');
    const { MODELS, STREAM, SAMPLE_RATE } = require('../src/speech/config');
    const modelsDir = path.join(app.getPath('appData'), 'Captain Bing Bong', 'models');
    const settings = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), 'Captain Bing Bong', 'settings.json'), 'utf8'));
    const clipsDir = path.resolve(arg('clips'));
    const out = path.resolve(arg('out', 'whisper.json'));

    const t0 = performance.now();
    const engine = await createEngine({
      whisperPath: path.join(modelsDir, MODELS.whisper.file),
      vadPath: path.join(modelsDir, MODELS.vad.file),
    });
    console.log(`whisper loaded (${engine.variant}) in ${(performance.now() - t0).toFixed(0)} ms`);

    const wakePrompt = (settings.wakeWords || []).join(', ');
    const hyps = {};
    const wake = {};
    let audioMs = 0;
    let busyMs = 0;
    for (const name of fs.readdirSync(clipsDir).filter((n) => /\.wav$/i.test(n)).sort()) {
      const audio = readWav(path.join(clipsDir, name));
      const b0 = performance.now();
      hyps[name] = await engine.transcribe(audio);
      busyMs += performance.now() - b0;
      audioMs += (audio.length / SAMPLE_RATE) * 1000;
      wake[name] = await engine.transcribe(audio.subarray(0, STREAM.wakeWindowSec * SAMPLE_RATE), { prompt: wakePrompt });
      console.log(`${name}: ${hyps[name]}\n   wake-window: ${wake[name]}`);
    }
    console.log(`whole-clip RTF ${(busyMs / audioMs).toFixed(3)} (one pass per clip; the app re-transcribes every ${STREAM.stepMs} ms)`);
    fs.writeFileSync(out, JSON.stringify(hyps, null, 2));
    fs.writeFileSync(out.replace(/\.json$/, '') + '-wake.json', JSON.stringify(wake, null, 2));
    await engine.release();
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
