'use strict';

/**
 * Minimal edit to turn `previous` into `next`, assuming the caret sits at
 * the end of `previous`:
 *
 *   1. press Left `keep` times (step over the unchanged tail),
 *   2. press Backspace `truncate` times (delete the changed middle),
 *   3. type `append` (the new middle),
 *   4. press Right `keep` times (back to the end).
 *
 * The common prefix is never touched, and the common suffix is stepped over
 * with arrow keys rather than deleted and retyped. So a correction early in
 * a long hypothesis ("their" → "there") costs a few cheap arrow presses
 * instead of retyping everything after it. With keep = 0 this is the plain
 * common-prefix diff from getitout.
 *
 * @param {string} previous
 * @param {string} next
 * @returns {{ truncate: number, append: string, keep: number }}
 */
function diffTranscript(previous, next) {
  let prefix = 0;
  const max = Math.min(previous.length, next.length);
  while (prefix < max && previous[prefix] === next[prefix]) prefix++;

  let suffix = 0;
  const maxSuffix = max - prefix;
  while (
    suffix < maxSuffix &&
    previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix++;
  }
  // Never split a surrogate pair (emoji) at either edge of the edit.
  while (suffix > 0 && isLowSurrogate(next.charCodeAt(next.length - suffix))) suffix--;
  while (prefix > 0 && isLowSurrogate(next.charCodeAt(prefix))) prefix--;

  return {
    truncate: previous.length - prefix - suffix,
    append: next.slice(prefix, next.length - suffix),
    keep: suffix,
  };
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** What `previous` becomes after an edit — the inverse of diffTranscript. */
function applyEdit(previous, { truncate, append, keep = 0 }) {
  const end = previous.length - keep;
  return previous.slice(0, end - truncate) + append + previous.slice(end);
}

module.exports = { diffTranscript, applyEdit };
