'use strict';

// Settings persisted as JSON in the per-user app data folder
// (e.g. %APPDATA%/Captain Bing Bong/settings.json).

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = Object.freeze({
  // Electron accelerator syntax.
  hotkey: 'CommandOrControl+Shift+Space',
  // Seconds without speech, while awake, before a wake word is required
  // again. 0 = never sleep.
  sleepTimerSeconds: 60,
  wakeWords: ['captain', 'cap', 'bing bong'],
  // Microphone to capture from. '' = the system default. The label is kept
  // too: device ids can change between launches or when a mic is re-plugged,
  // so it's the fallback match.
  micDeviceId: '',
  micLabel: '',
});

const MAX_SLEEP_SECONDS = 24 * 60 * 60;

/** Coerce untrusted input (file contents or renderer IPC) into valid settings. */
function sanitize(input, base = DEFAULTS) {
  const out = { ...base };
  if (!input || typeof input !== 'object') return out;

  if (typeof input.hotkey === 'string') out.hotkey = input.hotkey.trim().slice(0, 100);

  const secs = Number(input.sleepTimerSeconds);
  if (Number.isFinite(secs)) out.sleepTimerSeconds = Math.min(MAX_SLEEP_SECONDS, Math.max(0, Math.round(secs)));

  if (typeof input.micDeviceId === 'string') out.micDeviceId = input.micDeviceId.slice(0, 200);
  if (typeof input.micLabel === 'string') out.micLabel = input.micLabel.trim().slice(0, 200);
  if (!out.micDeviceId) out.micLabel = '';

  if (Array.isArray(input.wakeWords)) {
    const seen = new Set();
    out.wakeWords = input.wakeWords
      .filter((w) => typeof w === 'string')
      .map((w) => w.trim().replace(/\s+/g, ' ').slice(0, 60))
      .filter((w) => w && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase()))
      .slice(0, 50);
  }
  return out;
}

function createSettingsStore(dir) {
  const file = path.join(dir, 'settings.json');
  let current = { ...DEFAULTS };
  const isNew = !fs.existsSync(file); // first launch on this machine/user
  try {
    current = sanitize(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    // Missing or unreadable: start from defaults.
  }

  return {
    isNew,
    get: () => ({ ...current, wakeWords: [...current.wakeWords] }),
    /** Merge a partial update, persist, and return the new settings. */
    update(partial) {
      current = sanitize(partial, current);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(current, null, 2));
      fs.renameSync(tmp, file);
      return this.get();
    },
  };
}

module.exports = { DEFAULTS, sanitize, createSettingsStore };
