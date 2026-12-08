'use strict';

// Windows text injection via direct SendInput calls (no nut.js, no
// clipboard). Ported from getitout apps/desktop/src/main/typing/sendInputWindows.ts.
//
// koffi and user32.dll are loaded lazily on first use, so requiring this
// module on macOS/Linux is harmless.

let api = null;

function load() {
  if (api) return api;
  const koffi = require('koffi');

  // Mirrors the Win32 structs used by SendInput (winuser.h). Field order,
  // widths, and the KEYBDINPUT/MOUSEINPUT/HARDWAREINPUT union all have to
  // match the real ABI exactly — koffi computes correct platform alignment
  // from these definitions, but only if the shapes themselves are right.
  const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
    wVk: 'uint16_t',
    wScan: 'uint16_t',
    dwFlags: 'uint32_t',
    time: 'uint32_t',
    dwExtraInfo: 'uintptr_t',
  });
  const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
    dx: 'int32_t',
    dy: 'int32_t',
    mouseData: 'uint32_t',
    dwFlags: 'uint32_t',
    time: 'uint32_t',
    dwExtraInfo: 'uintptr_t',
  });
  const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', {
    uMsg: 'uint32_t',
    wParamL: 'uint16_t',
    wParamH: 'uint16_t',
  });
  const INPUT_UNION = koffi.union('INPUT_UNION', {
    ki: KEYBDINPUT,
    mi: MOUSEINPUT,
    hi: HARDWAREINPUT,
  });
  const INPUT = koffi.struct('INPUT', {
    type: 'uint32_t',
    u: INPUT_UNION,
  });

  const user32 = koffi.load('user32.dll');
  const SendInput = user32.func('uint32_t SendInput(uint32_t cInputs, INPUT* pInputs, int cbSize)');
  const inputSize = koffi.sizeof(INPUT);

  api = {
    sendEvents(events) {
      SendInput(events.length, events, inputSize);
    },
  };
  return api;
}

const INPUT_KEYBOARD = 1;
const KEYEVENTF_KEYUP = 0x0002;
// Sends a literal UTF-16 code unit instead of a virtual-key code, so
// punctuation/capitals/unicode all work uniformly without needing
// keyboard-layout-aware VK+shift mapping — Windows synthesizes the
// equivalent WM_CHAR itself.
const KEYEVENTF_UNICODE = 0x0004;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const VK_BACK = 0x08;
const VK_LEFT = 0x25;
const VK_RIGHT = 0x27;

function keyEvent(vk, keyUp, extended = false) {
  const flags = (keyUp ? KEYEVENTF_KEYUP : 0) | (extended ? KEYEVENTF_EXTENDEDKEY : 0);
  return {
    type: INPUT_KEYBOARD,
    u: { ki: { wVk: vk, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
  };
}

function unicodeEvent(codeUnit, keyUp) {
  return {
    type: INPUT_KEYBOARD,
    u: {
      ki: {
        wVk: 0,
        wScan: codeUnit,
        dwFlags: KEYEVENTF_UNICODE | (keyUp ? KEYEVENTF_KEYUP : 0),
        time: 0,
        dwExtraInfo: 0,
      },
    },
  };
}

// KEYEVENTF_UNICODE doesn't deliver the character itself — it posts a
// WM_KEYDOWN/WM_KEYUP with wParam = VK_PACKET, and the *target's own message
// loop* only resolves the actual character later, when it calls
// TranslateMessage on that message (which is what posts the real WM_CHAR).
// Queuing many VK_PACKET events before the target has drained/translated
// each one is a known failure mode — Windows doesn't keep per-message
// character state robustly under that kind of burst, so it can resolve
// several queued packets to the same (most recently set) character, or lose
// the ordering entirely. That's the stuck/repeated/transposed character
// corruption seen in testing. So each character goes out as its own
// SendInput call with a short gap after it for the target's loop to
// translate it before the next one arrives.
const UNICODE_EVENT_DELAY_MS = 15;

// VK_BACK has none of the above ambiguity — it's a real virtual key, fully
// resolved by the standard keyboard input path the instant it's delivered.
// So a whole run of backspaces can go out as a single batched SendInput call
// (still in array order) and only needs one settle delay afterward. The
// delay is longer than the per-character one since it covers the target
// catching up on the whole batch at once.
const BACKSPACE_CHUNK_DELAY_MS = 40;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Arrow keys are real virtual keys too, so they batch like backspaces. They
// live on the extended-key cluster; without the flag some apps read them as
// numpad 4/6.
function keyRunEvents(vk, count, extended = false) {
  const events = [];
  for (let i = 0; i < count; i++) {
    events.push(keyEvent(vk, false, extended), keyEvent(vk, true, extended));
  }
  return events;
}

/**
 * Plays an edit: `keep` Left presses, `backspaces` deletions, types
 * `insert`, then `keep` Right presses back to the end. Arrow and backspace
 * runs go out as batched chunks; each inserted character goes out as its
 * own paced down/up pair, with shouldAbort checked before every character
 * so a focus change can interrupt playback.
 *
 * @param {number} backspaces
 * @param {string} insert
 * @param {() => boolean} shouldAbort
 * @param {number} [keep=0]
 */
async function playEditWindows(backspaces, insert, shouldAbort, keep = 0) {
  const { sendEvents } = load();

  if (keep > 0) {
    if (shouldAbort()) return;
    sendEvents(keyRunEvents(VK_LEFT, keep, true));
    await delay(BACKSPACE_CHUNK_DELAY_MS);
  }

  // An abort means focus already moved to another window, so bail without
  // sending anything more — Right presses would land in the new window. The
  // focus change starts a fresh segment, so the old caret position is moot.
  if (backspaces > 0) {
    if (shouldAbort()) return;
    sendEvents(keyRunEvents(VK_BACK, backspaces));
    await delay(BACKSPACE_CHUNK_DELAY_MS);
  }

  // Iterating by UTF-16 code unit (not by code point) is intentional: it
  // naturally handles characters outside the BMP as surrogate pairs, which
  // is exactly what KEYEVENTF_UNICODE expects — Windows reassembles them.
  // Keydown and keyup are separate calls so the keydown — the one
  // TranslateMessage needs to resolve into a WM_CHAR — gets its own clear
  // window before anything else follows it.
  for (let i = 0; i < insert.length; i++) {
    if (shouldAbort()) return;
    const codeUnit = insert.charCodeAt(i);
    sendEvents([unicodeEvent(codeUnit, false)]);
    await delay(UNICODE_EVENT_DELAY_MS);
    sendEvents([unicodeEvent(codeUnit, true)]);
    await delay(UNICODE_EVENT_DELAY_MS);
  }

  if (keep > 0) {
    sendEvents(keyRunEvents(VK_RIGHT, keep, true));
    await delay(BACKSPACE_CHUNK_DELAY_MS);
  }
}

module.exports = { playEditWindows };
