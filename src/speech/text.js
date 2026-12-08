'use strict';

// Cleanup for raw Whisper output.

// Whisper emits bracketed/parenthesized annotations on non-speech audio:
// [BLANK_AUDIO], (music), [ Silence ], *coughs* …
const ANNOTATION = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪+/g;

const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

/**
 * Collapse decoder loops — the failure mode where Whisper repeats itself
 * ("Solved. Solved. Solved. Solved.", "… very little delay. Ahoy there …
 * very little delay.", "thank you thank you thank you"). Anywhere in the
 * text, a run of the same words repeated back to back is cut to one copy:
 *   - 3+ word phrases: when repeated even once (real speech almost never
 *     says the same 3+ words twice in a row),
 *   - 1–2 word phrases: only when repeated 3+ times in a row, so real
 *     doubled words ("very very", "no no") survive.
 */
function trimRepeats(text) {
  const words = text.split(/\s+/).filter(Boolean);
  const keys = words.map(norm);
  const same = (a, b, len) => {
    for (let k = 0; k < len; k++) if (keys[a + k] !== keys[b + k] || !keys[a + k]) return false;
    return true;
  };
  const out = [];
  let i = 0;
  while (i < words.length) {
    let collapsed = false;
    // Shortest repeating unit first, so 4x "thank you" becomes one, not two.
    for (let len = 1; len <= Math.floor((words.length - i) / 2); len++) {
      let copies = 1;
      while (i + (copies + 1) * len <= words.length && same(i, i + copies * len, len)) copies++;
      if (copies >= (len >= 3 ? 2 : 3)) {
        // Keep the last copy: it carries the punctuation that follows.
        out.push(...words.slice(i + (copies - 1) * len, i + copies * len));
        i += copies * len;
        collapsed = true;
        break;
      }
    }
    if (!collapsed) out.push(words[i++]);
  }
  return out.join(' ');
}

// Whisper learned from subtitles, where a pause mid-thought is written as an
// ellipsis: "so I was thinking..." / "...and then". In dictation, chunks are
// cut at pauses, so those ellipses are artifacts, not punctuation.
const ELLIPSIS = /\s*(?:\.{2,}|…)+\s*/g;

function stripEllipses(text) {
  return text
    .replace(ELLIPSIS, (m, offset, whole) => {
      const atStart = offset === 0;
      const atEnd = offset + m.length === whole.length;
      if (atStart || atEnd) return '';
      return ' ';
    })
    .trim();
}

function cleanTranscript(raw) {
  const text = raw.replace(ANNOTATION, ' ').replace(/\s+/g, ' ').trim();
  return trimRepeats(stripEllipses(text));
}

module.exports = { cleanTranscript, trimRepeats, stripEllipses, norm };
