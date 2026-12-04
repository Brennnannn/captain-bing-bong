'use strict';

// Cleanup for raw Whisper output.

// Whisper emits bracketed/parenthesized annotations on non-speech audio:
// [BLANK_AUDIO], (music), [ Silence ], *coughs* …
const ANNOTATION = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪+/g;

/**
 * Trim repeated trailing runs of words — the decoder-loop failure mode
 * ("… very little delay. Ahoy there … very little delay.", "thank you
 * thank you thank you"). Only runs of 3+ words are considered so real
 * doubled words ("very very") survive.
 */
function trimRepeats(text) {
  let words = text.split(/\s+/).filter(Boolean);
  const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
  let changed = true;
  while (changed) {
    changed = false;
    const n = words.length;
    for (let len = Math.floor(n / 2); len >= 3; len--) {
      let same = true;
      for (let i = 0; i < len && same; i++) same = norm(words[n - len + i]) === norm(words[n - 2 * len + i]);
      if (same) {
        words = words.slice(0, n - len);
        changed = true;
        break;
      }
    }
  }
  return words.join(' ');
}

function cleanTranscript(raw) {
  return trimRepeats(raw.replace(ANNOTATION, ' ').replace(/\s+/g, ' ').trim());
}

module.exports = { cleanTranscript, trimRepeats };
