'use strict';

// Tiny word error rate helper for the Nemotron spike's clip comparison.
//
//   node scripts/wer.js <clipsDir> <hyp.json> [<hyp.json> ...]
//
// <clipsDir>/refs.txt holds one reference per line: `<name>.wav<TAB>text`
// (or `<name>.wav  text`). Each hyp.json is { "<name>.wav": "text", ... } as
// written by nemotron-spike.js --clips / whisper-clips.js.

const fs = require('node:fs');
const path = require('node:path');

// Spelled-out small numbers count the same as digits ("three" = "3"), so
// number formatting style isn't scored as a recognition error.
const NUMBERS = Object.fromEntries(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'
    .split(' ')
    .map((w, i) => [w, String(i)])
    .concat([['thirty', '30'], ['forty', '40'], ['fifty', '50'], ['sixty', '60'], ['seventy', '70'], ['eighty', '80'], ['ninety', '90']])
);

/** Lowercase, drop punctuation (keep in-word apostrophes), split on hyphens. */
function normalize(text) {
  return words(text).map((w) => NUMBERS[w] || w);
}

function words(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/<[a-z]{2}(-[a-z]{2})?>/g, ' ') // stray language tags
    .replace(/[‘’]/g, "'")
    .replace(/[-–—/]/g, ' ')
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .replace(/(^|\s)'+|'+(?=\s|$)/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** Levenshtein over words: { errors, words, sub, del, ins }. */
function align(refWords, hypWords) {
  const n = refWords.length;
  const m = hypWords.length;
  // d[i][j] = [cost, sub, del, ins]
  let prev = Array.from({ length: m + 1 }, (_, j) => [j, 0, 0, j]);
  for (let i = 1; i <= n; i++) {
    const cur = [[i, 0, i, 0]];
    for (let j = 1; j <= m; j++) {
      const same = refWords[i - 1] === hypWords[j - 1];
      const s = prev[j - 1];
      const d = prev[j];
      const a = cur[j - 1];
      const opts = [
        [s[0] + (same ? 0 : 1), s[1] + (same ? 0 : 1), s[2], s[3]],
        [d[0] + 1, d[1], d[2] + 1, d[3]],
        [a[0] + 1, a[1], a[2], a[3] + 1],
      ];
      cur.push(opts.reduce((x, y) => (y[0] < x[0] ? y : x)));
    }
    prev = cur;
  }
  const [errors, sub, del, ins] = prev[m];
  return { errors, words: n, sub, del, ins };
}

function wer(ref, hyp) {
  return align(normalize(ref), normalize(hyp));
}

function readRefs(clipsDir) {
  const refs = {};
  const file = path.join(clipsDir, 'refs.txt');
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(\S+\.wav)\s+(.*\S)\s*$/i);
    if (m) refs[m[1]] = m[2];
  }
  return refs;
}

/** Corpus WER of hyps against refs, plus per-clip rows. */
function score(refs, hyps) {
  let errors = 0;
  let words = 0;
  const rows = [];
  for (const [name, ref] of Object.entries(refs)) {
    if (!(name in hyps)) continue;
    const r = wer(ref, hyps[name]);
    errors += r.errors;
    words += r.words;
    rows.push({ name, ...r, hyp: hyps[name] });
  }
  return { wer: words ? errors / words : NaN, errors, words, rows };
}

module.exports = { normalize, wer, readRefs, score };

if (require.main === module) {
  const [clipsDir, ...hypFiles] = process.argv.slice(2);
  if (!clipsDir || !hypFiles.length) {
    console.error('usage: node scripts/wer.js <clipsDir> <hyp.json> [...]');
    process.exit(2);
  }
  const refs = readRefs(clipsDir);
  for (const f of hypFiles) {
    const s = score(refs, JSON.parse(fs.readFileSync(f, 'utf8')));
    console.log(`${path.basename(f)}: WER ${(s.wer * 100).toFixed(2)}% (${s.errors}/${s.words}) over ${s.rows.length} clips`);
    for (const r of s.rows) if (r.errors) console.log(`  ${r.name}: ${r.errors} err (S${r.sub} D${r.del} I${r.ins})  ${r.hyp}`);
  }
}
