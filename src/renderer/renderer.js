'use strict';

const $ = (id) => document.getElementById(id);
const api = window.bingBong;
const isMac = api.platform === 'darwin';

let snap = null;
let capturing = false;

// ---- Hotkey display + capture ---------------------------------------------

const MAC_SYMBOLS = { CommandOrControl: '⌘', Command: '⌘', Cmd: '⌘', Control: '⌃', Ctrl: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Super: '⌘' };

function formatAccelerator(accel) {
  if (!accel) return 'None';
  const parts = accel.split('+');
  if (isMac) return parts.map((p) => MAC_SYMBOLS[p] || p).join('');
  return parts.map((p) => (p === 'CommandOrControl' ? 'Ctrl' : p === 'Super' ? 'Win' : p)).join(' + ');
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

function acceleratorFromEvent(e) {
  const key = keyFromCode(e.code);
  if (!key) return null; // a lone modifier, or a key we don't map
  const mods = [];
  if (isMac ? e.metaKey : e.ctrlKey) mods.push('CommandOrControl');
  if (isMac && e.ctrlKey) mods.push('Control');
  if (!isMac && e.metaKey) mods.push('Super');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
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
    ? 'Use at least one modifier (or an F-key). Esc cancels.'
    : snap.hotkeyError || 'Click, then press a new shortcut.';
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
  capturing = false;
  $('hotkey').classList.remove('capturing');
  // Saving re-registers the hotkey in main, so no separate capture-end call.
  render(await api.updateSettings({ hotkey: accel }));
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
  renderHotkey();
  renderWakeWords();
}

api.onUpdate(render);
api.get().then(render);
