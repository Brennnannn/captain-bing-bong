'use strict';

// Plays an edit plan (see diff.js) through a platform's key primitives.
// Each platform supplies left/right/backspace(n) and type(text, shouldAbort);
// this walks the steps, checking shouldAbort before each one. An abort means
// focus already moved to another window, so nothing more is sent — not even
// the Right presses home, which would land in the new window. The focus
// change starts a fresh segment, so the old caret position is moot.

/**
 * @param {import('./diff').EditPlan} plan
 * @param {() => boolean} shouldAbort
 * @param {{ left(n: number): Promise<void>, right(n: number): Promise<void>,
 *           backspace(n: number): Promise<void>,
 *           type(text: string, shouldAbort: () => boolean): Promise<void> }} keys
 * @returns {Promise<{ aborted: boolean }>}
 */
async function playPlan({ steps, restoreRight = 0 }, shouldAbort, keys) {
  for (const step of steps) {
    if (shouldAbort()) return { aborted: true };
    if (step.kind === 'skip') {
      if (step.count > 0) await keys.left(step.count);
      continue;
    }
    if (step.deleteCount > 0) await keys.backspace(step.deleteCount);
    if (step.insertText) {
      if (shouldAbort()) return { aborted: true };
      await keys.type(step.insertText, shouldAbort);
    }
  }
  if (shouldAbort()) return { aborted: true };
  if (restoreRight > 0) await keys.right(restoreRight);
  return { aborted: false };
}

module.exports = { playPlan };
