'use strict';

// Windows text injection via direct SendInput calls (no nut.js, no
// clipboard). Ported from getitout apps/desktop/src/main/pipeline/
// input-to-windows.ts (branch wip/pairing-and-arrow-diff).
//
// Characters the focused window's keyboard layout can type with a plain or
// Shift-modified key go out as real virtual keys, paced one key at a time
// for a smooth typing effect. Anything else (accents behind AltGr or dead keys, smart
// punctuation, CJK, emoji) falls back to paced KEYEVENTF_UNICODE packets.
//
// koffi and user32.dll are loaded lazily on first use, so requiring this
// module on macOS/Linux is harmless.

const { playPlan } = require('./play');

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
  // VkKeyScanExW's answer depends on the keyboard layout, and the one that
  // matters is the focused window's, not this process's.
  const GetForegroundWindow = user32.func('void* GetForegroundWindow()');
  const GetWindowThreadProcessId = user32.func('uint32_t GetWindowThreadProcessId(void* hWnd, uint32_t* lpdwProcessId)');
  const GetKeyboardLayout = user32.func('void* GetKeyboardLayout(uint32_t idThread)');
  // Which key (low byte) plus modifiers (high byte: 1 Shift, 2 Ctrl, 4 Alt)
  // produce a character on a layout; -1 if none does.
  const VkKeyScanExW = user32.func('int16_t VkKeyScanExW(uint16_t ch, void* dwhkl)');
  // With MAPVK_VK_TO_CHAR the top bit flags a dead key.
  const MapVirtualKeyExW = user32.func('uint32_t MapVirtualKeyExW(uint32_t uCode, uint32_t uMapType, void* dwhkl)');
  const inputSize = koffi.sizeof(INPUT);
  const MAPVK_VK_TO_CHAR = 2;

  api = {
    sendEvents(events) {
      SendInput(events.length, events, inputSize);
    },
    layout() {
      const hwnd = GetForegroundWindow();
      return GetKeyboardLayout(GetWindowThreadProcessId(hwnd, null));
    },
    vkKeyScan: (codeUnit, hkl) => VkKeyScanExW(codeUnit, hkl),
    isDeadKey: (vk, hkl) => (MapVirtualKeyExW(vk, MAPVK_VK_TO_CHAR, hkl) & 0x80000000) !== 0,
  };
  return api;
}

const INPUT_KEYBOARD = 1;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
// Sends a literal UTF-16 code unit instead of a virtual-key code; Windows
// synthesizes the WM_CHAR itself. The fallback for characters the layout
// has no plain or Shift key for.
const KEYEVENTF_UNICODE = 0x0004;
const VK_BACK = 0x08;
const VK_SHIFT = 0x10;
const VK_LEFT = 0x25;
const VK_RIGHT = 0x27;

const SHIFT_BIT = 0x01;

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

// Real virtual keys (Backspace, arrows, letters) have none of that
// ambiguity: they're resolved by the standard keyboard path the instant
// they're delivered. So a whole Backspace or arrow run goes out as one batched SendInput call
// (still in array order) with one settle delay after it. The delay scales
// with the batch, since a big final-pass rewrite takes the target's message
// loop measurably longer to drain than a two-key fix.
const REAL_KEY_SETTLE_FLOOR_MS = 40;
const REAL_KEY_EVENT_SETTLE_MS = 1;
const settleDelayMs = (eventCount) => REAL_KEY_SETTLE_FLOOR_MS + eventCount * REAL_KEY_EVENT_SETTLE_MS;

// Inserted letters could go out as one batch too (getItOut does), but then
// a whole partial lands at once. Pacing them one key at a time reads as smooth typing and
// still outruns speech (~15 characters a second) several times over; it also
// lets a focus change stop typing between any two characters. Backspace and
// arrow runs stay batched. (On Windows a timer may round up to ~15 ms.)
const KEY_PACE_MS = 10;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @typedef {{ vk: number, shift: boolean }} LayoutKey */

/**
 * Returns codeUnit → the key that types it on the layout, or null. Only a
 * plain or Shift-modified key counts: Ctrl/Alt combinations (AltGr
 * characters) and dead keys fall back to unicode, since getting a dead-key
 * sequence wrong silently mangles the character. Cached per resolver (one
 * resolver per plan).
 *
 * @param {(codeUnit: number) => number} vkKeyScan  VkKeyScanExW on the layout
 * @param {(vk: number) => boolean} isDeadKey
 * @returns {(codeUnit: number) => LayoutKey | null}
 */
function layoutResolver(vkKeyScan, isDeadKey) {
  const cache = new Map();
  return (codeUnit) => {
    if (cache.has(codeUnit)) return cache.get(codeUnit);
    let key = null;
    const result = vkKeyScan(codeUnit);
    if (result !== -1) {
      const vk = result & 0xff;
      const mods = (result >> 8) & 0xff;
      if ((mods & ~SHIFT_BIT) === 0 && !isDeadKey(vk)) key = { vk, shift: (mods & SHIFT_BIT) !== 0 };
    }
    cache.set(codeUnit, key);
    return key;
  };
}

/**
 * Splits text into maximal, in-order runs of layout keys vs unicode
 * fallback, so one accented word mid-sentence doesn't push the whole insert
 * onto the slow path. Works per UTF-16 unit: a surrogate half never resolves
 * to a key, so a pair stays together in a unicode run.
 *
 * @param {string} text
 * @param {(codeUnit: number) => LayoutKey | null} resolve
 * @returns {Array<{ kind: 'keys', keys: LayoutKey[] } | { kind: 'unicode', text: string }>}
 */
function splitInsertRuns(text, resolve) {
  const runs = [];
  for (let i = 0; i < text.length; i++) {
    const key = resolve(text.charCodeAt(i));
    const last = runs[runs.length - 1];
    if (key) {
      if (last && last.kind === 'keys') last.keys.push(key);
      else runs.push({ kind: 'keys', keys: [key] });
    } else if (last && last.kind === 'unicode') last.text += text[i];
    else runs.push({ kind: 'unicode', text: text[i] });
  }
  return runs;
}

/** Down/up events for a run of layout keys, each Shift-wrapped if needed. */
function layoutKeyEvents(keys) {
  const events = [];
  for (const { vk, shift } of keys) {
    if (shift) events.push(keyEvent(VK_SHIFT, false));
    events.push(keyEvent(vk, false), keyEvent(vk, true));
    if (shift) events.push(keyEvent(VK_SHIFT, true));
  }
  return events;
}

// Arrow keys live on the extended-key cluster; without the flag some apps
// read them as numpad 4/6.
function repeatedKeyEvents(vk, count, extended = false) {
  const events = [];
  for (let i = 0; i < count; i++) {
    events.push(keyEvent(vk, false, extended), keyEvent(vk, true, extended));
  }
  return events;
}

/**
 * Plays an edit plan (see diff.js). Arrow and backspace runs go out as
 * batched SendInput calls; inserted text goes out one paced key at a time,
 * as a real layout key where possible and a unicode packet otherwise.
 * shouldAbort is checked before every inserted character.
 *
 * @param {import('./diff').EditPlan} plan
 * @param {() => boolean} shouldAbort
 * @param {ReturnType<typeof load>} [win]  user32 bindings (tests pass fakes)
 */
async function playEditWindows(plan, shouldAbort, win = load()) {
  // Queried once per plan: a layout switch mid-plan is rare enough to ignore.
  const hkl = win.layout();
  const resolve = layoutResolver(
    (codeUnit) => win.vkKeyScan(codeUnit, hkl),
    (vk) => win.isDeadKey(vk, hkl),
  );
  const batch = async (events) => {
    win.sendEvents(events);
    await delay(settleDelayMs(events.length));
  };
  return playPlan(plan, shouldAbort, {
    left: (n) => batch(repeatedKeyEvents(VK_LEFT, n, true)),
    right: (n) => batch(repeatedKeyEvents(VK_RIGHT, n, true)),
    backspace: (n) => batch(repeatedKeyEvents(VK_BACK, n)),
    async type(text, abort) {
      for (const run of splitInsertRuns(text, resolve)) {
        if (abort()) return;
        if (run.kind === 'keys') {
          for (const key of run.keys) {
            if (abort()) return;
            win.sendEvents(layoutKeyEvents([key]));
            await delay(KEY_PACE_MS);
          }
          continue;
        }
        // Keydown and keyup are separate calls so the keydown — the one
        // TranslateMessage needs to resolve into a WM_CHAR — gets its own
        // clear window. Surrogate pairs go out as two units, which is what
        // KEYEVENTF_UNICODE expects.
        for (let i = 0; i < run.text.length; i++) {
          if (abort()) return;
          const codeUnit = run.text.charCodeAt(i);
          win.sendEvents([unicodeEvent(codeUnit, false)]);
          await delay(UNICODE_EVENT_DELAY_MS);
          win.sendEvents([unicodeEvent(codeUnit, true)]);
          await delay(UNICODE_EVENT_DELAY_MS);
        }
      }
    },
  });
}

module.exports = {
  playEditWindows,
  // For tests.
  _internal: { layoutResolver, splitInsertRuns, layoutKeyEvents, repeatedKeyEvents, settleDelayMs },
};
