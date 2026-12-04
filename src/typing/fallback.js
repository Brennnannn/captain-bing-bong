'use strict';

// macOS/Linux text injection via nut.js — the interim fallback from
// getitout until those platforms get the same direct-injection treatment
// Windows has (see windows.js).
//
// macOS: the app needs Accessibility permission (System Settings → Privacy
// & Security → Accessibility) or keystrokes are silently dropped.
// Linux: only used when neither xdotool nor wtype is installed (see
// linux.js) — nut.js can't type shifted symbols or non-ASCII there.

let nut = null;

function load() {
  if (nut) return nut;
  nut = require('@nut-tree-fork/nut-js');
  // nut.js defaults to a human-paced delay between every key down/up pair.
  nut.keyboard.config.autoDelayMs = 0;
  return nut;
}

/**
 * @param {number} backspaces
 * @param {string} insert
 * @param {() => boolean} shouldAbort  checked before every keystroke
 * @returns {Promise<{ aborted: boolean, playedBackspaces: number }>}
 */
async function playEditFallback(backspaces, insert, shouldAbort) {
  const { keyboard, Key } = load();

  for (let i = 0; i < backspaces; i++) {
    if (shouldAbort()) return { aborted: true, playedBackspaces: i };
    await keyboard.pressKey(Key.Backspace);
    await keyboard.releaseKey(Key.Backspace);
  }

  if (insert) {
    if (shouldAbort()) return { aborted: true, playedBackspaces: backspaces };
    await keyboard.type(insert);
  }
  return { aborted: false, playedBackspaces: backspaces };
}

module.exports = { playEditFallback };
