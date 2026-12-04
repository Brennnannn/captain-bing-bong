'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { diffTranscript } = require('../src/typing/diff');

const apply = (prev, { truncate, append }) => prev.slice(0, prev.length - truncate) + append;

test('pure append', () => {
  assert.deepStrictEqual(diffTranscript('hello', 'hello world'), { truncate: 0, append: ' world' });
});

test('revises the tail only', () => {
  assert.deepStrictEqual(diffTranscript('Captain Bing Bang', 'Captain Bing Bong!'), { truncate: 3, append: 'ong!' });
});

test('from empty and to empty', () => {
  assert.deepStrictEqual(diffTranscript('', 'abc'), { truncate: 0, append: 'abc' });
  assert.deepStrictEqual(diffTranscript('abc', ''), { truncate: 3, append: '' });
});

test('applying the diff always reproduces the target', () => {
  const cases = [['the cat sat', 'the cap sat on'], ['same', 'same'], ['abc', 'xyz'], ['naïve 🎉', 'naïve 🎊 ok']];
  for (const [a, b] of cases) assert.strictEqual(apply(a, diffTranscript(a, b)), b);
});
