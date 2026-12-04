'use strict';

const $ = (id) => document.getElementById(id);
const api = window.bingBong;
const isMac = api.platform === 'darwin';

let snap = null;
let capturing = false;

// ---- Hotkey display + capture ---------------------------------------------

const MAC_SYMBOLS = { CommandOrControl: '⌘', Command: '⌘', Cmd: '⌘', Control: '⌃', Ctrl: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Super: '⌘' };

const MOUSE_NAMES = { Mouse3: 'Middle click', Mouse4: 'Mouse 4 (Back)', Mouse5: 'Mouse 5 (Forward)' };

function formatAccelerator(accel) {
  if (!accel) return 'None';
  const parts = accel.split('+');
  const mouse = MOUSE_NAMES[parts[parts.length - 1]];
  if (mouse) parts.pop();
  let text;
  if (isMac) text = parts.map((p) => MAC_SYMBOLS[p] || p).join('');
  else text = parts.map((p) => (p === 'CommandOrControl' ? 'Ctrl' : p === 'Super' ? 'Win' : p)).join(' + ');
  if (!mouse) return text;
  return text ? `${text}${isMac ? ' ' : ' + '}${mouse}` : mouse;
}

// KeyboardEvent.code → Electron accelerator key name.
function keyFromCode(code) {
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
  if ((m = /^Digit(\d)$/.exec(code))) return m[1];
  if ((m = /^Numpad(\d)$/.exec(code))) return 'num' + m[1];
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  const named = {
    Space: 'Space', Enter: 'Return', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete',
    Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`',
  };
  return named[code] || null;
}

function modsFromEvent(e) {
  const mods = [];
  if (isMac ? e.metaKey : e.ctrlKey) mods.push('CommandOrControl');
  if (isMac && e.ctrlKey) mods.push('Control');
  if (!isMac && e.metaKey) mods.push('Super');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return mods;
}

function acceleratorFromEvent(e) {
  const key = keyFromCode(e.code);
  if (!key) return null; // a lone modifier, or a key we don't map
  const mods = modsFromEvent(e);
  // Require a modifier unless it's a function key, so a bare letter can't
  // hijack normal typing system-wide.
  if (!mods.length && !/^F\d+$/.test(key)) return null;
  return [...mods, key].join('+');
}

function setCapturing(on) {
  capturing = on;
  api.setCapturingHotkey(on);
  $('hotkey').classList.toggle('capturing', on);
  renderHotkey();
}

function renderHotkey() {
  const btn = $('hotkey');
  const hint = $('hotkeyHint');
  btn.textContent = capturing ? 'Press a shortcut…' : formatAccelerator(snap.settings.hotkey);
  hint.classList.toggle('error', !capturing && !!snap.hotkeyError);
  hint.textContent = capturing
    ? 'Press a key combo (with a modifier, or an F-key) or a side mouse button. Esc cancels.'
    : snap.hotkeyError || 'Click, then press a new shortcut or mouse button.';
}

$('hotkey').addEventListener('click', () => setCapturing(!capturing));

document.addEventListener('keydown', async (e) => {
  if (!capturing) {
    if (e.key === 'Escape') api.hide();
    return;
  }
  e.preventDefault();
  if (e.key === 'Escape') return setCapturing(false);
  const accel = acceleratorFromEvent(e);
  if (!accel) return; // keep waiting for a full combo
  saveHotkey(accel);
});

async function saveHotkey(accel) {
  capturing = false;
  $('hotkey').classList.remove('capturing');
  // Saving re-registers the hotkey in main, so no separate capture-end call.
  render(await api.updateSettings({ hotkey: accel }));
}

// MouseEvent.button → binding name (libuiohook numbering, as main expects).
// Left (0) and right (2) are never bindable.
const MOUSE_BUTTONS = { 1: 'Mouse3', 3: 'Mouse4', 4: 'Mouse5' };

document.addEventListener('mousedown', (e) => {
  if (!capturing) return;
  const name = MOUSE_BUTTONS[e.button];
  if (!name) return; // left click still works normally (e.g. clicking the field again cancels)
  e.preventDefault();
  const mods = modsFromEvent(e);
  // A bare middle click is too common (pasting, opening links in tabs).
  if (name === 'Mouse3' && !mods.length) {
    $('hotkeyHint').textContent = 'Middle click needs a modifier: hold Ctrl, Alt or Shift too.';
    return;
  }
  saveHotkey([...mods, name].join('+'));
});
// Stop side buttons from navigating back/forward while recording.
document.addEventListener('mouseup', (e) => {
  if (capturing && MOUSE_BUTTONS[e.button]) e.preventDefault();
});

// ---- Microphone ------------------------------------------------------------------

function option(value, text) {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = text;
  return o;
}

function renderMic() {
  const select = $('mic');
  const { micDeviceId, micLabel } = snap.settings;
  const mics = snap.mics || [];
  const options = [option('', 'System default')];
  mics.forEach((m, i) => options.push(option(m.deviceId, m.label || `Microphone ${i + 1}`)));
  // Saved choice by id, else by label (ids can change between launches).
  const match = mics.find((m) => m.deviceId === micDeviceId) || (micLabel && mics.find((m) => m.label === micLabel));
  let value = match ? match.deviceId : '';
  if (micDeviceId && !match) {
    // Keep showing the chosen mic while it's unplugged, rather than silently switching.
    options.push(option(micDeviceId, `${micLabel || 'Selected microphone'} (not connected)`));
    value = micDeviceId;
  }
  if (document.activeElement !== select) {
    select.replaceChildren(...options);
    select.value = value;
  }
  const hint = $('micHint');
  hint.hidden = !snap.micNotice;
  hint.textContent = snap.micNotice || '';
}

$('mic').addEventListener('change', async () => {
  const id = $('mic').value;
  const mic = (snap.mics || []).find((m) => m.deviceId === id);
  if (id && !mic) return; // the "(not connected)" placeholder: nothing changes
  render(await api.updateSettings({ micDeviceId: id, micLabel: mic ? mic.label : '' }));
});

// ---- Sleep timer ----------------------------------------------------------------

$('sleep').addEventListener('change', async () => {
  render(await api.updateSettings({ sleepTimerSeconds: $('sleep').value }));
});

// ---- Wake words -----------------------------------------------------------------

function renderWakeWords() {
  const list = $('wakeList');
  list.replaceChildren(
    ...snap.settings.wakeWords.map((word) => {
      const li = document.createElement('li');
      li.textContent = word;
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '×';
      x.title = `Remove “${word}”`;
      x.addEventListener('click', async () => {
        const wakeWords = snap.settings.wakeWords.filter((w) => w !== word);
        render(await api.updateSettings({ wakeWords }));
      });
      li.append(x);
      return li;
    })
  );
  if (!snap.settings.wakeWords.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No wake words — the system can’t wake once asleep.';
    list.append(li);
  }
}

$('wakeInput').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  const word = $('wakeInput').value.trim();
  if (!word) return;
  $('wakeInput').value = '';
  render(await api.updateSettings({ wakeWords: [...snap.settings.wakeWords, word] }));
});

// ---- State + toggle -------------------------------------------------------------

$('toggle').addEventListener('click', async () => render(await api.toggle()));
$('quit').addEventListener('click', () => api.quit());

function renderSpeech(status) {
  const box = $('speechStatus');
  box.hidden = !status.label;
  box.classList.toggle('error', status.phase === 'error');
  $('speechLabel').textContent = status.label;
  const bar = $('speechProgress');
  bar.hidden = status.phase !== 'downloading';
  if (!bar.hidden) bar.value = status.received / status.total;
}

function render(next) {
  snap = next;
  document.body.dataset.state = snap.state;
  $('stateLabel').textContent = snap.stateLabel;
  $('toggle').textContent = snap.state === 'off' ? 'Activate' : 'Deactivate';
  $('toggle').classList.toggle('danger', snap.state !== 'off');
  if (document.activeElement !== $('sleep')) $('sleep').value = snap.settings.sleepTimerSeconds;
  renderSpeech(snap.speech);
  $('welcome').hidden = !snap.firstRun;
  $('welcomeHotkey').textContent = formatAccelerator(snap.settings.hotkey);
  renderHotkey();
  renderMic();
  renderWakeWords();
}

api.onUpdate(render);
api.get().then(render);
