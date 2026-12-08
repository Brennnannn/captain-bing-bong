'use strict';

// Linux text injection. nut.js's Linux backend can't type most symbols: it
// sends the base key without Shift ("!" becomes "1", "?" becomes "/") and
// silently drops quotes, accented letters and emoji. Speech-to-text output
// is full of those, so on Linux we shell out to a tool that handles any
// Unicode character:
//   - X11 (and XWayland apps): xdotool  (apt install xdotool)
//   - Wayland:                 wtype    (apt install wtype)
// If neither is installed we fall back to nut.js and log a warning once.

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const { logger } = require('./logger');
const { playEditFallback } = require('./fallback');

const execFileAsync = promisify(execFile);

// xdotool decodes its text argument using the current locale and rejects
// non-ASCII ("Invalid multi-byte sequence") unless it's UTF-8. Desktop
// sessions usually are, but a bare or C/POSIX locale isn't — force one.
const utf8Env = (() => {
  const current = process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || '';
  return /utf-?8/i.test(current) ? process.env : { ...process.env, LC_ALL: 'C.UTF-8' };
})();

const run = (file, args) => execFileAsync(file, args, { env: utf8Env });

// Backspaces are batched like on Windows, but text is sent in short chunks
// so a focus switch can still interrupt a long insert part-way.
const INSERT_CHUNK_CHARS = 24;

// Characters not on the keyboard layout (é, emoji…) are typed by xdotool
// temporarily remapping a spare keycode. With no delay it reverts the
// remap before the target app has read it and the character is lost;
// 12ms per key was reliable in testing (Windows paces at ~30ms per char).
const XDOTOOL_KEY_DELAY_MS = '12';

let backend; // 'xdotool' | 'wtype' | 'nut'

function onPath(bin) {
  return (process.env.PATH || '').split(path.delimiter).some((dir) => {
    try {
      fs.accessSync(path.join(dir, bin), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

function pickBackend() {
  if (backend) return backend;
  const wayland = process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY;
  const order = wayland ? ['wtype', 'xdotool'] : ['xdotool', 'wtype'];
  backend = order.find(onPath) || 'nut';
  if (backend === 'nut') {
    logger.warn(
      'typing: neither xdotool nor wtype found; falling back to nut.js, which cannot type ' +
        'shifted symbols or non-ASCII characters. Install xdotool (X11) or wtype (Wayland).'
    );
  } else {
    logger.info('typing: linux backend', { backend });
  }
  return backend;
}

function chunks(text, size) {
  // Split on code points so surrogate pairs (emoji) are never cut in half.
  const chars = Array.from(text);
  const out = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''));
  return out;
}

const commands = {
  xdotool: {
    key: (name, n) => ['xdotool', ['key', '--clearmodifiers', '--delay', '0', '--repeat', String(n), name]],
    type: (text) => ['xdotool', ['type', '--clearmodifiers', '--delay', XDOTOOL_KEY_DELAY_MS, '--', text]],
  },
  wtype: {
    key: (name, n) => ['wtype', Array.from({ length: n }, () => ['-k', name]).flat()],
    type: (text) => ['wtype', ['--', text]],
  },
};

/**
 * @param {number} backspaces
 * @param {string} insert
 * @param {() => boolean} shouldAbort
 * @param {number} [keep=0]  characters to step over with Left/Right (see diffTranscript)
 */
async function playEditLinux(backspaces, insert, shouldAbort, keep = 0) {
  const which = pickBackend();
  if (which === 'nut') return playEditFallback(backspaces, insert, shouldAbort, keep);

  const cmd = commands[which];
  // Aborts send nothing more: focus has already moved to another window.
  if (keep > 0) {
    if (shouldAbort()) return { aborted: true, playedBackspaces: 0 };
    await run(...cmd.key('Left', keep));
  }
  if (backspaces > 0) {
    if (shouldAbort()) return { aborted: true, playedBackspaces: 0 };
    await run(...cmd.key('BackSpace', backspaces));
  }
  for (const piece of chunks(insert, INSERT_CHUNK_CHARS)) {
    if (shouldAbort()) return { aborted: true, playedBackspaces: backspaces };
    await run(...cmd.type(piece));
  }
  if (keep > 0) await run(...cmd.key('Right', keep));
  return { aborted: false, playedBackspaces: backspaces };
}

module.exports = { playEditLinux };
