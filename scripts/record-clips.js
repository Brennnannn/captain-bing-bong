'use strict';

// Records the Phase 0 dictation clips through the app's own mic pipeline
// (MicCapture: the hidden capture page, 16 kHz AudioContext), from the mic
// chosen in the app's settings, and writes 16 kHz mono WAVs plus refs.txt
// for scripts/wer.js.
//
//   npx electron scripts/record-clips.js --out D:/cbb-scratch/clips
//
// Quit Captain Bing Bong first so the two don't fight over the mic.

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const PROMPTS = [
  ['01-send', 'Send it.'],
  ['02-okay', 'Okay, sounds good.'],
  ['03-paragraph', "New paragraph. Thanks for the quick reply, I'll take a look tonight."],
  ['04-runon-meeting', 'So I was thinking that we could move the meeting to Thursday afternoon because half the team is out on Wednesday and honestly nobody is going to be ready to present the numbers before then anyway.'],
  ['05-runon-laptop', 'The main problem with the current setup is that every time the laptop goes to sleep the microphone stops working and you have to unplug it and plug it back in before it shows up again.'],
  ['06-invoice', "The invoice total was $1,249.50 and it's due on March 3rd, 2027."],
  ['07-callback', 'Call me back at 555-0142 after 4:30 pm.'],
  ['08-copies', 'We need three copies for the twelve people on the second floor.'],
  ['09-names', "Ask Priya and Joaquin whether they've talked to Siobhan from the Kraków office yet."],
  ['10-tech', 'I pushed the fix to GitHub, updated the README, and pinged Marcus on Discord.'],
  ['11-question', "Did you get my message? I wasn't sure if it went through."],
  ['12-nearmiss', 'Let me recap the bingo night results for Bonnie before the meeting.'],
  ['13-wake-captain', 'Captain, start a new email to the design team.'],
  ['14-wake-bingbong', 'Bing bong, are you listening?'],
  ['15-wake-cap', 'Cap, open a new line and write that down.'],
  ['16-wake-heycaptain', "Hey captain, what's on my calendar tomorrow?"],
  ['17-wake-bingbong-list', "Bing bong. Okay, let's keep going with the list."],
  ['18-captain', 'Captain.'],
  ['19-bingbong', 'Bing bong.'],
  ['20-cap', 'Cap.'],
];

const SAMPLE_RATE = 16000;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

function writeWav(file, samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    data.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

const outDir = path.resolve(arg('out', path.join(__dirname, '..', '..', 'cbb-scratch', 'clips')));
// Own profile, so this can't disturb the app's; the mic is matched by id, then label.
app.setPath('userData', path.join(app.getPath('temp'), 'cbb-record-clips'));

app.whenReady().then(async () => {
  const { MicCapture } = require('../src/speech/capture');
  const settingsFile = path.join(app.getPath('appData'), 'Captain Bing Bong', 'settings.json');
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {}
  fs.mkdirSync(outDir, { recursive: true });

  const mic = new MicCapture();
  if (settings.micDeviceId) mic.setDevice({ deviceId: settings.micDeviceId, label: settings.micLabel || '' });

  let win = null;
  let recording = null; // Float32Array chunks while recording
  let micLabel = '(starting…)';
  mic.on('audio', (chunk) => recording && recording.push(Float32Array.from(chunk)));
  mic.on('status', (s) => {
    micLabel = s.ok ? s.label + (s.missing ? ` (wanted “${s.missing}”, not found!)` : '') : `error: ${s.error}`;
    console.log('mic:', micLabel);
    if (win) win.webContents.send('mic', micLabel);
  });
  await mic.start();

  win = new BrowserWindow({
    width: 760,
    height: 420,
    title: 'Record Phase 0 clips',
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  win.setMenuBarVisibility(false);
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE));
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('init', { prompts: PROMPTS, outDir, mic: micLabel, done: PROMPTS.map(([n]) => fs.existsSync(path.join(outDir, `${n}.wav`))) });
  });

  ipcMain.on('start', () => {
    recording = [];
  });
  ipcMain.handle('stop', (_e, index) => {
    const chunks = recording || [];
    recording = null;
    const n = chunks.reduce((s, c) => s + c.length, 0);
    const all = new Float32Array(n);
    let k = 0;
    for (const c of chunks) {
      all.set(c, k);
      k += c.length;
    }
    let peak = 0;
    for (const v of all) peak = Math.max(peak, Math.abs(v));
    const [name] = PROMPTS[index];
    writeWav(path.join(outDir, `${name}.wav`), all);
    writeRefs();
    return { seconds: n / SAMPLE_RATE, peak };
  });

  function writeRefs() {
    const lines = PROMPTS.filter(([n]) => fs.existsSync(path.join(outDir, `${n}.wav`))).map(([n, t]) => `${n}.wav\t${t}`);
    fs.writeFileSync(path.join(outDir, 'refs.txt'), lines.join('\n') + '\n');
  }

  win.on('closed', () => {
    mic.destroy();
    app.quit();
  });
});

const PAGE = `<!doctype html><html><head><style>
body{font:16px system-ui,sans-serif;margin:24px;background:#fafafa;color:#222}
#prompt{font-size:24px;line-height:1.35;min-height:110px;margin:12px 0 18px}
button{font-size:16px;padding:8px 18px;margin-right:8px}
#rec.on{background:#d33;color:#fff}
.meta{color:#666;font-size:13px}#status{margin-top:14px;min-height:20px}
</style></head><body>
<div class="meta">Mic: <b id="mic"></b></div>
<div class="meta" id="count"></div>
<div id="prompt"></div>
<button id="prev">◀ Prev</button><button id="rec">● Record</button><button id="next">Next ▶</button>
<div id="status" class="meta"></div>
<p class="meta">Click Record, pause half a second, read the line the way you would dictate it, pause, click Stop.
Space bar toggles recording. Re-record a clip by recording it again. Saved to <span id="out"></span></p>
<script>
const { ipcRenderer } = require('electron');
let prompts = [], done = [], i = 0, on = false;
const $ = (id) => document.getElementById(id);
function show() {
  $('count').textContent = 'Clip ' + (i + 1) + ' of ' + prompts.length + ' · ' + prompts[i][0] + (done[i] ? ' · recorded ✓' : '');
  $('prompt').textContent = prompts[i][1];
}
ipcRenderer.on('init', (_e, d) => { prompts = d.prompts; done = d.done; $('mic').textContent = d.mic; $('out').textContent = d.outDir;
  i = Math.max(0, done.indexOf(false)); show(); });
ipcRenderer.on('mic', (_e, m) => { $('mic').textContent = m; });
async function toggle() {
  if (!on) { on = true; ipcRenderer.send('start'); $('rec').textContent = '■ Stop'; $('rec').classList.add('on'); $('status').textContent = 'Recording…'; return; }
  on = false; $('rec').textContent = '● Record'; $('rec').classList.remove('on');
  const r = await ipcRenderer.invoke('stop', i);
  done[i] = true;
  $('status').textContent = 'Saved ' + r.seconds.toFixed(1) + ' s (peak ' + r.peak.toFixed(2) + (r.peak < 0.05 ? ' — very quiet, check the mic' : r.peak > 0.98 ? ' — clipping, back off a little' : '') + ')';
  if (i < prompts.length - 1) i++; else $('status').textContent += ' · all done, close this window';
  show();
}
$('rec').onclick = toggle;
$('prev').onclick = () => { if (!on && i > 0) { i--; show(); } };
$('next').onclick = () => { if (!on && i < prompts.length - 1) { i++; show(); } };
document.querySelectorAll('button').forEach((b) => b.addEventListener('focus', () => b.blur())); // Space is ours
document.addEventListener('keydown', (e) => { if (e.code === 'Space') { e.preventDefault(); toggle(); } });
</script></body></html>`;
