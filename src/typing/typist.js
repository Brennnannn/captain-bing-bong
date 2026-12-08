'use strict';

// Serialized, abortable keystroke playback with focus-aware pausing.
// Ported from getitout apps/desktop/src/main/typing/typeTranscript.ts.
//
// In getitout the "segment" handshake went to the phone over WebSocket.
// Here it's a callback (setSegmentRequester) for whatever produces text —
// e.g. the local Whisper transcriber — and that producer confirms the new
// segment by sending an edit with isFinal = true (or calling confirmSegment).

const { logger } = require('./logger');
const { playEditWindows } = require('./windows');
const { playEditFallback } = require('./fallback');
const { playEditLinux } = require('./linux');

// How long to wait for the producer to confirm a forced segment boundary
// before giving up and resuming anyway, so a stalled producer can't leave
// typing paused forever.
const SEGMENT_CONFIRMATION_TIMEOUT_MS = 2000;

// The producer always sends a diff against its own last-sent string — no
// reconstructed "master transcript" lives here. This module's only job is
// to play each edit (truncate N chars, then type this string), or not play
// it at all while paused.

// Keystroke playback is paced, so a focus switch can land mid-playback.
// Every contextSwitch bumps this; playback checks it before every keystroke
// and bails the moment it's stale.
let epoch = 0;

// True whenever edits should be discarded rather than played — either
// because our own window is focused (nothing to type into) or because we've
// just arrived at a real target and are waiting for the producer to confirm
// a fresh segment boundary before it's safe to resume.
let paused = true;

// True only between requesting a forced segment boundary and receiving the
// isFinal that confirms it. This is what makes an incoming isFinal mean
// "safe to resume" — without it, a natural segment boundary arriving while
// parked in our own window would incorrectly unpause with nothing pending.
let awaitingSegmentConfirmation = false;
let confirmationTimer = null;

let requestNewSegment = () => {};

function setSegmentRequester(fn) {
  requestNewSegment = typeof fn === 'function' ? fn : () => {};
}

function clearConfirmationTimer() {
  if (confirmationTimer) {
    clearTimeout(confirmationTimer);
    confirmationTimer = null;
  }
}

function resume() {
  paused = false;
  awaitingSegmentConfirmation = false;
  clearConfirmationTimer();
}

/**
 * Called on every trigger that means focus moved — a click, Tab, or a
 * foreground-window change. Leaving wherever we were stops typing
 * immediately and unconditionally. Landing on a real target additionally
 * requests a fresh segment and stays paused until that's confirmed; landing
 * on our own window just stays paused with no request.
 *
 * @param {boolean} isOwnWindowFocused
 */
function contextSwitch(isOwnWindowFocused) {
  epoch++;
  paused = true;
  clearConfirmationTimer();

  if (isOwnWindowFocused) {
    awaitingSegmentConfirmation = false;
    logger.debug('typist: contextSwitch into own window, paused with no request');
    return;
  }

  awaitingSegmentConfirmation = true;
  logger.debug('typist: contextSwitch to a real target, requesting new segment');
  try {
    requestNewSegment();
  } catch (error) {
    logger.error('typist: segment requester threw', error);
  }
  confirmationTimer = setTimeout(() => {
    logger.debug('typist: segment confirmation timed out, resuming anyway');
    resume();
  }, SEGMENT_CONFIRMATION_TIMEOUT_MS);
}

/**
 * Called once when a dictation session starts, to set the initial paused
 * state to match wherever focus already is. No segment request either way:
 * the transcript is empty at session start, so nothing stale to discard.
 *
 * @param {boolean} isOwnWindowFocused
 */
function initializeFocus(isOwnWindowFocused) {
  epoch++;
  clearConfirmationTimer();
  awaitingSegmentConfirmation = false;
  paused = isOwnWindowFocused;
}

/** Producer-side confirmation, for producers that don't use isFinal. */
function confirmSegment() {
  if (awaitingSegmentConfirmation) {
    logger.debug('typist: segment confirmed explicitly, resuming');
    resume();
  }
}

// Edits can arrive faster than keystrokes can be played back, so calls are
// chained onto this promise rather than run concurrently — otherwise two
// overlapping edits could interleave their keystrokes. Each link swallows
// its own errors so one failure can't wedge every later edit behind it.
let pending = Promise.resolve();

function runOnQueue(fn) {
  pending = pending.then(fn).catch((error) => {
    logger.error('typist: failed to process queued edit', error);
  });
  return pending;
}

/**
 * Queue an edit: step left over `keep` characters, delete `truncate`
 * characters, type `append`, then step right over `keep` again (see
 * diffTranscript). With keep = 0 it's plain backspace-and-type at the end.
 *
 * @param {number} truncate
 * @param {string} append
 * @param {boolean} [isFinal=false]  true at a segment boundary
 * @param {number} [keep=0]  unchanged characters after the edit
 * @returns {Promise<void>} resolves once this edit has played (or been dropped)
 */
function queueEdit(truncate, append, isFinal = false, keep = 0) {
  return runOnQueue(() => applyEdit(truncate, append, isFinal, keep));
}

/** Resolves once everything queued so far has played. */
function drain() {
  return pending;
}

async function applyEdit(truncate, append, isFinal, keep) {
  if (paused) {
    if (awaitingSegmentConfirmation && isFinal) {
      logger.debug('typist: segment confirmed, resuming');
      resume();
    }
    // Discarded either way — this is either old-segment content from before
    // the confirmation, or arriving while parked in our own window.
    return;
  }

  const myEpoch = epoch;
  const shouldAbort = () => epoch !== myEpoch;
  logger.debug('typist: playing edit', { truncate, append, keep, epoch: myEpoch });

  if (process.platform === 'win32') {
    await playEditWindows(truncate, append, shouldAbort, keep);
    return;
  }

  const play = process.platform === 'linux' ? playEditLinux : playEditFallback;
  const result = await play(truncate, append, shouldAbort, keep);
  if (result.aborted) {
    logger.debug('typist: playback superseded by a focus switch', {
      playedBackspaces: result.playedBackspaces,
      totalBackspaces: truncate,
    });
  }
}

function isPaused() {
  return paused;
}

module.exports = {
  queueEdit,
  drain,
  contextSwitch,
  initializeFocus,
  confirmSegment,
  setSegmentRequester,
  isPaused,
};
