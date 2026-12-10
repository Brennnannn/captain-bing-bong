'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { computeHunks, planEdit, typePlan, applyPlan, planCost } = require('../src/typing/diff');

const replace = (deleteCount, insertText) => ({ kind: 'replace', deleteCount, insertText });
const skip = (count) => ({ kind: 'skip', count });

test('pure append', () => {
  assert.deepStrictEqual(planEdit('hello', 'hello world'), { steps: [replace(0, ' world')], restoreRight: 0 });
});

test('no change, no steps', () => {
  assert.deepStrictEqual(planEdit('same', 'same'), { steps: [], restoreRight: 0 });
  assert.deepStrictEqual(planEdit('', ''), { steps: [], restoreRight: 0 });
});

test('revises the tail only', () => {
  assert.deepStrictEqual(planEdit('Captain Bing Bang', 'Captain Bing Bong!'), {
    steps: [replace(3, 'ong!')],
    restoreRight: 0,
  });
});

test('a correction mid-sentence steps over the unchanged tail', () => {
  assert.deepStrictEqual(planEdit('I put it over their by the door.', 'I put it over there by the door.'), {
    steps: [skip(13), replace(2, 're')],
    restoreRight: 13,
  });
});

test('two corrections far apart fix each in place, not everything between', () => {
  const a = 'their going to the store too buy milk';
  const b = "they're going to the store to buy milk";
  const plan = planEdit(a, b);
  assert.strictEqual(plan.steps.filter((s) => s.kind === 'replace').length, 2);
  assert.strictEqual(applyPlan(a, plan), b);
  // Nothing of "going to the store" is retyped.
  for (const s of plan.steps) if (s.kind === 'replace') assert.ok(!s.insertText.includes('store'));
});

test('short coincidental matches are not used as anchors', () => {
  // "o" and "l" are shared, but nothing of 3+ characters: one clean replace.
  assert.deepStrictEqual(computeHunks('hello', 'world'), [
    { kind: 'change', oldText: [...'hello'], newText: [...'world'] },
  ]);
});

test('from empty and to empty', () => {
  assert.deepStrictEqual(planEdit('', 'abc'), { steps: [replace(0, 'abc')], restoreRight: 0 });
  assert.deepStrictEqual(planEdit('abc', ''), { steps: [replace(3, '')], restoreRight: 0 });
  assert.deepStrictEqual(typePlan('hi'), { steps: [replace(0, 'hi')], restoreRight: 0 });
});

test('applying the plan always reproduces the target', () => {
  const cases = [
    ['the cat sat', 'the cap sat on'],
    ['same', 'same'],
    ['abc', 'xyz'],
    ['aa', 'aaa'],
    ['aaa', 'aa'],
    ['naïve 🎉', 'naïve 🎊 ok'],
    ['go 🎉 now', 'go 🎊 now'],
    ['one two three four', 'one too three four'],
    ['one two three four five', 'one too three for five six'],
    ['a b c d e f g', 'g f e d c b a'],
    ['five five five five', 'five five'],
    [' Okay so the', ' Okay, so then the'],
  ];
  for (const [a, b] of cases) assert.strictEqual(applyPlan(a, planEdit(a, b)), b, `${a} → ${b}`);
});

test('emoji count as one key press', () => {
  const plan = planEdit('go 🎉 now', 'go 🎊 now');
  assert.deepStrictEqual(plan, { steps: [skip(4), replace(1, '🎊')], restoreRight: 4 });
});

test('never costs more than the prefix/suffix diff on a single change', () => {
  const a = 'I put it over their by the door.';
  const b = 'I put it over there by the door.';
  assert.strictEqual(planCost(planEdit(a, b)), 13 + 2 + 2 + 13);
});
