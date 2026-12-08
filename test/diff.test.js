'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { diffTranscript, applyEdit } = require('../src/typing/diff');

test('pure append', () => {
  assert.deepStrictEqual(diffTranscript('hello', 'hello world'), { truncate: 0, append: ' world', keep: 0 });
});

test('revises the tail only', () => {
  assert.deepStrictEqual(diffTranscript('Captain Bing Bang', 'Captain Bing Bong!'), { truncate: 3, append: 'ong!', keep: 0 });
});

test('a correction mid-sentence steps over the unchanged tail', () => {
  assert.deepStrictEqual(
    diffTranscript('I put it over their by the door.', 'I put it over there by the door.'),
    { truncate: 2, append: 're', keep: 13 }
  );
});

test('from empty and to empty', () => {
  assert.deepStrictEqual(diffTranscript('', 'abc'), { truncate: 0, append: 'abc', keep: 0 });
  assert.deepStrictEqual(diffTranscript('abc', ''), { truncate: 3, append: '', keep: 0 });
});

test('applying the diff always reproduces the target', () => {
  const cases = [
    ['the cat sat', 'the cap sat on'],
    ['same', 'same'],
    ['abc', 'xyz'],
    ['aa', 'aaa'],
    ['aaa', 'aa'],
    ['naïve 🎉', 'naïve 🎊 ok'],
    ['go 🎉 now', 'go 🎊 now'],
    ['one two three four', 'one too three four'],
  ];
  for (const [a, b] of cases) assert.strictEqual(applyEdit(a, diffTranscript(a, b)), b);
});

test('never splits a surrogate pair', () => {
  const { append } = diffTranscript('go 🎉 now', 'go 🎊 now');
  assert.strictEqual(append, '🎊');
});
