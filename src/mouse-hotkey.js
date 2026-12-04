'use strict';

// Mouse-button hotkeys. Electron's globalShortcut only knows keyboard keys,
// so a binding like "Mouse4" or "Shift+Mouse3" goes through the shared
// system-wide input hook instead. The hook can only watch, not swallow, so
// the click still reaches whatever app is under the cursor.
//
// Buttons use libuiohook numbering: 3 = middle, 4 = back (X1), 5 = forward (X2).
// Left/right click (1/2) are never allowed.

const MODIFIERS = new Set(['CommandOrControl', 'Control', 'Ctrl', 'Command', 'Cmd', 'Alt', 'Option', 'Shift', 'Super']);

/**
 * Parse a mouse binding. Returns null if `accel` isn't one (a keyboard
 * accelerator), else { button, mods } or { error }.
 */
function parseMouseBinding(accel, platform = process.platform) {
  if (typeof accel !== 'string') return null;
  const parts = accel.split('+');
  const m = /^Mouse(\d+)$/.exec(parts[parts.length - 1]);
  if (!m) return null;
  const button = Number(m[1]);
  if (button < 3 || button > 5) return { error: 'Only the middle and side mouse buttons can be used.' };

  const isMac = platform === 'darwin';
  const mods = { ctrl: false, alt: false, shift: false, meta: false };
  for (const p of parts.slice(0, -1)) {
    if (!MODIFIERS.has(p)) return { error: 'That shortcut isn’t valid.' };
    if (p === 'CommandOrControl') mods[isMac ? 'meta' : 'ctrl'] = true;
    else if (p === 'Control' || p === 'Ctrl') mods.ctrl = true;
    else if (p === 'Command' || p === 'Cmd' || p === 'Super') mods.meta = true;
    else if (p === 'Alt' || p === 'Option') mods.alt = true;
    else if (p === 'Shift') mods.shift = true;
  }
  // A bare middle click is too common (pasting, opening links in tabs).
  if (button === 3 && !Object.values(mods).some(Boolean)) {
    return { error: 'Middle click needs a modifier, e.g. Ctrl + middle click.' };
  }
  return { button, mods };
}

/** Does a uiohook mousedown event match a parsed binding? Modifiers must match exactly. */
function matches(binding, event) {
  return (
    event.button === binding.button &&
    !!event.ctrlKey === binding.mods.ctrl &&
    !!event.altKey === binding.mods.alt &&
    !!event.shiftKey === binding.mods.shift &&
    !!event.metaKey === binding.mods.meta
  );
}

class MouseHotkey {
  constructor(inputHook) {
    this.inputHook = inputHook;
    this.binding = null;
    this.handler = null;
  }

  /** Listen for `binding` (from parseMouseBinding) and call `onPress`. Throws if the hook can't start. */
  register(binding, onPress) {
    this.unregister();
    const { uIOhook } = this.inputHook.acquire();
    this.binding = binding;
    this.handler = (event) => {
      if (matches(binding, event)) onPress();
    };
    uIOhook.on('mousedown', this.handler);
  }

  unregister() {
    if (!this.handler) return;
    this.inputHook.load().uIOhook.off('mousedown', this.handler);
    this.inputHook.release();
    this.handler = null;
    this.binding = null;
  }
}

module.exports = { parseMouseBinding, matches, MouseHotkey };
