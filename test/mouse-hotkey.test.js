'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseMouseBinding, matches } = require('../src/mouse-hotkey');

const none = { ctrl: false, alt: false, shift: false, meta: false };

test('keyboard accelerators are not mouse bindings', () => {
  assert.strictEqual(parseMouseBinding('CommandOrControl+Shift+Space'), null);
  assert.strictEqual(parseMouseBinding('F13'), null);
  assert.strictEqual(parseMouseBinding(''), null);
});

test('side buttons work bare; modifiers parse per platform', () => {
  assert.deepStrictEqual(parseMouseBinding('Mouse4'), { button: 4, mods: none });
  assert.deepStrictEqual(parseMouseBinding('Mouse5'), { button: 5, mods: none });
  assert.deepStrictEqual(parseMouseBinding('CommandOrControl+Shift+Mouse4', 'win32').mods, { ...none, ctrl: true, shift: true });
  assert.deepStrictEqual(parseMouseBinding('CommandOrControl+Mouse4', 'darwin').mods, { ...none, meta: true });
});

test('middle click needs a modifier; left/right are refused', () => {
  assert.ok(parseMouseBinding('Mouse3').error);
  assert.deepStrictEqual(parseMouseBinding('Alt+Mouse3'), { button: 3, mods: { ...none, alt: true } });
  assert.ok(parseMouseBinding('Mouse1').error);
  assert.ok(parseMouseBinding('Shift+Mouse2').error);
  assert.ok(parseMouseBinding('Bogus+Mouse4').error);
});

test('matching requires the same button and exactly the same modifiers', () => {
  const b = parseMouseBinding('Shift+Mouse4', 'win32');
  assert.ok(matches(b, { button: 4, shiftKey: true }));
  assert.ok(!matches(b, { button: 4 }));
  assert.ok(!matches(b, { button: 4, shiftKey: true, ctrlKey: true }));
  assert.ok(!matches(b, { button: 5, shiftKey: true }));
});
