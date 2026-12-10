'use strict';

// Turns "what's typed" into "what should be typed" as keyboard steps,
// assuming the caret sits at the end of what's typed. Ported from getitout's
// diff-hunks.ts (apps/mobile/src/pipeline).
//
// A prefix/suffix diff can express only one changed region, so two
// corrections far apart ("their" near the start, "to" near the end) force
// retyping everything between them. Hunks instead find every shared
// contiguous run, so each changed region is fixed in place and the
// unchanged text between them is stepped over with arrow keys.
//
// This is deliberately not a plain longest common subsequence: on natural
// language that matches scattered single letters ("o", "l") and shreds one
// clean replace into many tiny ones. Anchoring on the longest common
// *substring* and recursing on either side means only real shared words or
// phrases (MIN_MATCH_LENGTH+) become anchors.
//
// Everything is counted in code points, not UTF-16 units: one Left or
// Backspace press moves over a whole emoji, not half of it.

const MIN_MATCH_LENGTH = 3;

/** @typedef {{ kind: 'equal', text: string[] } | { kind: 'change', oldText: string[], newText: string[] }} Hunk */
/** @typedef {{ kind: 'skip', count: number } | { kind: 'replace', deleteCount: number, insertText: string }} Step */
/** @typedef {{ steps: Step[], restoreRight: number }} EditPlan */

// O(n*m) DP with a rolling row; the match position falls out while filling.
function longestCommonSubstring(a, b) {
  let prev = new Array(b.length + 1).fill(0);
  let best = { aStart: 0, bStart: 0, length: 0 };
  for (let i = 1; i <= a.length; i++) {
    const curr = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      curr[j] = prev[j - 1] + 1;
      if (curr[j] > best.length) best = { aStart: i - curr[j], bStart: j - curr[j], length: curr[j] };
    }
    prev = curr;
  }
  return best;
}

function sameRun(a, b) {
  return a.length === b.length && a.every((c, i) => c === b[i]);
}

/** @returns {Hunk[]} */
function diffRecursive(a, b) {
  if (sameRun(a, b)) return a.length ? [{ kind: 'equal', text: a }] : [];
  if (!a.length || !b.length) return [{ kind: 'change', oldText: a, newText: b }];

  const m = longestCommonSubstring(a, b);
  if (m.length < MIN_MATCH_LENGTH) return [{ kind: 'change', oldText: a, newText: b }];

  return [
    ...diffRecursive(a.slice(0, m.aStart), b.slice(0, m.bStart)),
    { kind: 'equal', text: a.slice(m.aStart, m.aStart + m.length) },
    ...diffRecursive(a.slice(m.aStart + m.length), b.slice(m.bStart + m.length)),
  ];
}

// Each side is well formed, but the seams can abut two hunks of one kind.
function mergeAdjacent(hunks) {
  const out = [];
  for (const h of hunks) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === 'equal' && h.kind === 'equal') prev.text = prev.text.concat(h.text);
    else if (prev && prev.kind === 'change' && h.kind === 'change') {
      prev.oldText = prev.oldText.concat(h.oldText);
      prev.newText = prev.newText.concat(h.newText);
    } else out.push({ ...h });
  }
  return out;
}

/**
 * @param {string} previous
 * @param {string} next
 * @returns {Hunk[]}
 */
function computeHunks(previous, next) {
  return mergeAdjacent(diffRecursive(Array.from(previous), Array.from(next)));
}

/**
 * Keyboard steps that turn `previous` into `next`, starting with the caret
 * at the end of `previous`. Walks the hunks right to left: equal runs are
 * skipped with Left presses, changes are backspaced and retyped in place,
 * and the walk stops at the leftmost change. `restoreRight` Right presses
 * then return the caret to the end. Nothing changed → no steps.
 *
 * @param {string} previous
 * @param {string} next
 * @returns {EditPlan}
 */
function planEdit(previous, next) {
  const hunks = computeHunks(previous, next);
  const leftmost = hunks.findIndex((h) => h.kind === 'change');
  if (leftmost === -1) return { steps: [], restoreRight: 0 };

  const steps = [];
  let cursor = Array.from(previous).length;
  for (let i = hunks.length - 1; i >= leftmost; i--) {
    const h = hunks[i];
    if (h.kind === 'equal') {
      steps.push({ kind: 'skip', count: h.text.length });
      cursor -= h.text.length;
      continue;
    }
    steps.push({ kind: 'replace', deleteCount: h.oldText.length, insertText: h.newText.join('') });
    cursor += h.newText.length - h.oldText.length;
    // Typing left the caret after the insert; step back over it so the next
    // skip measures old, not-yet-visited text.
    if (i !== leftmost && h.newText.length) {
      steps.push({ kind: 'skip', count: h.newText.length });
      cursor -= h.newText.length;
    }
  }
  return { steps, restoreRight: Array.from(next).length - cursor };
}

/** Plan that just types `text` at the caret. */
function typePlan(text) {
  return planEdit('', text);
}

/** What `previous` becomes after playing a plan — the inverse of planEdit. */
function applyPlan(previous, { steps, restoreRight = 0 }) {
  const chars = Array.from(previous);
  let cursor = chars.length;
  for (const s of steps) {
    if (s.kind === 'skip') {
      cursor -= s.count;
    } else {
      const insert = Array.from(s.insertText);
      chars.splice(cursor - s.deleteCount, s.deleteCount, ...insert);
      cursor += insert.length - s.deleteCount;
    }
    if (cursor < 0) throw new Error('plan moves the caret past the start');
  }
  if (cursor + restoreRight !== chars.length) throw new Error('plan does not end at the end of the text');
  return chars.join('');
}

/** Rough keystroke count for a plan (logging, tests). */
function planCost({ steps, restoreRight = 0 }) {
  let n = restoreRight;
  for (const s of steps) n += s.kind === 'skip' ? s.count : s.deleteCount + Array.from(s.insertText).length;
  return n;
}

module.exports = { computeHunks, planEdit, typePlan, applyPlan, planCost, MIN_MATCH_LENGTH };
