'use strict';

// One system-wide input hook (uiohook) shared by everything that needs it:
// the typing focus guard and mouse-button hotkeys. uIOhook.start()/stop() are
// global, so callers acquire/release instead and the hook runs while anyone
// holds it.

let mod = null;
let users = 0;

function load() {
  if (!mod) mod = require('uiohook-napi');
  return mod;
}

/** Start the hook if it isn't running. Returns the uiohook-napi module. */
function acquire() {
  const m = load();
  if (users === 0) m.uIOhook.start();
  users++;
  return m;
}

function release() {
  if (users === 0) return;
  users--;
  if (users === 0) mod.uIOhook.stop();
}

module.exports = { acquire, release, load };
