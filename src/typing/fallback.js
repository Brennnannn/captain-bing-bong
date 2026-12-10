'use strict';

// macOS/Linux text injection via nut.js — the interim fallback from
// getitout until those platforms get the same direct-injection treatment
// Windows has (see windows.js).
//
// macOS: the app needs Accessibility permission (System Settings → Privacy
// & Security → Accessibility) or keystrokes are silently dropped.
// Linux: only used when neither xdotool nor wtype is installed (see
// linux.js) — nut.js can't type shifted symbols or non-ASCII there.

const { playPlan } = require('./play');

let nut = null;

function load() {
  if (nut) return nut;
  nut = require('@nut-tree-fork/nut-js');
  // nut.js defaults to a human-paced delay between every key down/up pair.
  nut.keyboard.config.autoDelayMs = 0;
  return nut;
}

/**
 * @param {import('./diff').EditPlan} plan
 * @param {() => boolean} shouldAbort  checked before every step
 * @returns {Promise<{ aborted: boolean }>}
 */
async function playEditFallback(plan, shouldAbort) {
  const { keyboard, Key } = load();
  const tap = (key) => async (n) => {
    for (let i = 0; i < n; i++) {
      await keyboard.pressKey(key);
      await keyboard.releaseKey(key);
    }
  };
  return playPlan(plan, shouldAbort, {
    left: tap(Key.Left),
    right: tap(Key.Right),
    backspace: tap(Key.Backspace),
    type: (text) => keyboard.type(text),
  });
}

module.exports = { playEditFallback };
