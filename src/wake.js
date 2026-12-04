'use strict';

const normalize = (s) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Whether `text` contains any wake word as whole word(s), ignoring case,
 * accents and punctuation ("Bing-bong!" matches "bing bong").
 * Returns the matched wake word, or null.
 *
 * @param {string} text
 * @param {string[]} wakeWords
 */
function findWakeWord(text, wakeWords) {
  const hay = ` ${normalize(text)} `;
  for (const word of wakeWords) {
    const needle = normalize(word);
    if (needle && hay.includes(` ${needle} `)) return word;
  }
  return null;
}

module.exports = { findWakeWord };
