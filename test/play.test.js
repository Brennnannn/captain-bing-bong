'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { planEdit } = require('../src/typing/diff');
const { playPlan } = require('../src/typing/play');

// Records primitive calls; `onCall` may flip the abort flag mid-plan.
function fakeKeys(onCall = () => {}) {
  const calls = [];
  const rec = (name) => async (arg) => {
    calls.push([name, arg]);
    onCall(name, arg);
  };
  return {
    calls,
    keys: { left: rec('left'), right: rec('right'), backspace: rec('backspace'), type: rec('type') },
  };
}

const a = 'their going to the store too buy milk';
const b = "they're going to the store to buy milk";

test('a multi-hunk plan plays as left / backspace / type / right in order', async () => {
  const { calls, keys } = fakeKeys();
  const result = await playPlan(planEdit(a, b), () => false, keys);
  assert.deepStrictEqual(result, { aborted: false });
  assert.deepStrictEqual(calls, [
    ['left', 9], // over " buy milk"
    ['backspace', 1], // "too" → "to"
    ['left', 22], // over " going to the store to"
    ['backspace', 2], // "their" → "the"
    ['type', "y're"], // → "they're"
    ['right', 31], // back to the end
  ]);
});

test('an abort partway sends nothing more, not even the Right presses home', async () => {
  let aborted = false;
  const { calls, keys } = fakeKeys((name) => {
    if (name === 'backspace') aborted = true; // focus moved after the first fix
  });
  const result = await playPlan(planEdit(a, b), () => aborted, keys);
  assert.deepStrictEqual(result, { aborted: true });
  assert.deepStrictEqual(calls, [
    ['left', 9],
    ['backspace', 1],
  ]);
});

test('an abort during typing skips the restore', async () => {
  let aborted = false;
  const { calls, keys } = fakeKeys((name) => {
    if (name === 'type') aborted = true;
  });
  const result = await playPlan(planEdit(a, b), () => aborted, keys);
  assert.deepStrictEqual(result, { aborted: true });
  assert.ok(!calls.some(([name]) => name === 'right'));
});
