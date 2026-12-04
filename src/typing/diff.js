'use strict';

/**
 * Minimal edit to turn `previous` into `next`: delete `truncate` chars from
 * the end, then type `append`. Common-prefix diff, from getitout's
 * diffTranscript.ts. A transcriber that re-emits its whole hypothesis on
 * every update can feed each one through this so only what changed is
 * retyped.
 *
 * @param {string} previous
 * @param {string} next
 * @returns {{ truncate: number, append: string }}
 */
function diffTranscript(previous, next) {
  let prefix = 0;
  const max = Math.min(previous.length, next.length);
  while (prefix < max && previous[prefix] === next[prefix]) prefix++;
  return { truncate: previous.length - prefix, append: next.slice(prefix) };
}

module.exports = { diffTranscript };
