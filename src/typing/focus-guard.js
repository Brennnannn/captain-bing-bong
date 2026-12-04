'use strict';

// Watches for anything that could move the caret — clicks, Tab, and
// foreground-window changes — and tells the typist, so it never types into
// the wrong place. Ported from getitout apps/desktop/src/main/index.ts.

const { logger } = require('./logger');
const inputHook = require('../input-hook');

// How often to poll the foreground window to catch keybind-driven app
// switches (Alt+Tab, Cmd+Tab, etc.) that involve no click at all. 250ms is
// cheap and imperceptible for this purpose.
const FOREGROUND_POLL_MS = 250;

let getWindows = null; // ESM-only package, loaded via dynamic import
let uiohookModule = null;
let running = false;
let pollTimer = null;
let lastForegroundWindowId = null;
let handlers = null;

async function loadDeps() {
  if (!getWindows) getWindows = await import('get-windows');
  if (!uiohookModule) uiohookModule = inputHook.load();
}

// Whether the OS-reported foreground window belongs to our own process.
// Deliberately not `win.isFocused()`: Electron's own focus bookkeeping lags
// behind a global low-level input hook (uiohook fires on the very first
// click away from our window before Electron has processed the blur).
// Querying the OS directly doesn't have that race.
function isOwnWindow(win) {
  return win?.owner?.processId === process.pid;
}

function activeWindowSafe() {
  try {
    return getWindows.activeWindowSync();
  } catch (error) {
    logger.error('focus-guard: activeWindowSync failed', error);
    return undefined;
  }
}

async function pollForegroundWindow(onSwitch) {
  try {
    const win = await getWindows.activeWindow();
    if (!win) return;
    if (lastForegroundWindowId !== null && win.id !== lastForegroundWindowId) {
      onSwitch('foreground window changed', win);
    }
    lastForegroundWindowId = win.id;
  } catch (error) {
    logger.error('focus-guard: failed to poll active window', error);
  }
}

/**
 * Start watching. `onSwitch(reason, isOwnWindowFocused)` fires on every
 * possible caret move. Returns whether our own window is focused right now,
 * for the typist's initializeFocus.
 *
 * @param {(reason: string, isOwnWindowFocused: boolean) => void} onSwitch
 * @returns {Promise<boolean>}
 */
async function start(onSwitch) {
  await loadDeps();
  if (running) return isOwnWindow(activeWindowSafe());
  running = true;

  const { uIOhook, UiohookKey } = uiohookModule;
  const fire = (reason, win) => {
    const own = isOwnWindow(win);
    logger.debug('focus-guard: switch', { reason, isOwnWindowFocused: own });
    onSwitch(reason, own);
  };

  handlers = {
    // A click anywhere can move the caret in a way no focus tracking would
    // catch (e.g. a different spot in the same window) — always a trigger.
    mousedown: () => fire('click', activeWindowSafe()),
    // Tab moves focus between fields (and is part of Ctrl+Tab/Alt+Tab).
    // Never triggered by our own synthetic input: playback only ever sends
    // backspaces and characters, never Tab.
    keydown: (event) => {
      if (event.keycode === UiohookKey.Tab) fire('tab key', activeWindowSafe());
    },
  };
  uIOhook.on('mousedown', handlers.mousedown);
  uIOhook.on('keydown', handlers.keydown);
  inputHook.acquire();

  lastForegroundWindowId = null;
  pollTimer = setInterval(() => void pollForegroundWindow(fire), FOREGROUND_POLL_MS);

  return isOwnWindow(activeWindowSafe());
}

function stop() {
  if (!running) return;
  running = false;
  const { uIOhook } = uiohookModule;
  uIOhook.off('mousedown', handlers.mousedown);
  uIOhook.off('keydown', handlers.keydown);
  inputHook.release();
  handlers = null;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

module.exports = { start, stop };
