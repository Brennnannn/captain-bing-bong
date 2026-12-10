'use strict';

// Public entry point for text output. Typical use from a transcriber:
//
//   const typing = require('./typing');
//   await typing.startSession({ onSegmentRequested: () => transcriber.newSegment() });
//   typing.queueEdit(planEdit(typed, next), isFinal);   // or typing.typeText('hello')
//   typing.stopSession();

const typist = require('./typist');
const focusGuard = require('./focus-guard');
const { planEdit, typePlan } = require('./diff');
const { logger } = require('./logger');

let active = false;

/**
 * Begin a dictation session: start watching focus and set the initial
 * paused state from wherever focus is now.
 *
 * @param {{ onSegmentRequested?: () => void }} [options]
 */
async function startSession({ onSegmentRequested } = {}) {
  typist.setSegmentRequester(onSegmentRequested);
  const ownWindowFocused = await focusGuard.start((reason, own) => typist.contextSwitch(own));
  typist.initializeFocus(ownWindowFocused);
  active = true;
  logger.info('typing session started', { ownWindowFocused });
}

function stopSession() {
  focusGuard.stop();
  typist.contextSwitch(true); // pause + abort anything mid-playback
  typist.setSegmentRequester(null);
  active = false;
  logger.info('typing session stopped');
}

/** Append plain text at the caret (no deletions). */
function typeText(text) {
  return typist.queueEdit(typePlan(text), false);
}

module.exports = {
  startSession,
  stopSession,
  isSessionActive: () => active,
  typeText,
  queueEdit: typist.queueEdit,
  confirmSegment: typist.confirmSegment,
  drain: typist.drain,
  isPaused: typist.isPaused,
  planEdit,
};
