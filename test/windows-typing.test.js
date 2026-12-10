'use strict';
// The pure parts of Windows typing, with a fake user32: a US-like layout
// where letters are plain keys, capitals and some punctuation need Shift,
// '€' needs AltGr (Ctrl+Alt), '`' sits on a dead key, and everything else
// is not on the layout.
const test = require('node:test');
const assert = require('node:assert');
const { playEditWindows, _internal } = require('../src/typing/windows');
const { layoutResolver, splitInsertRuns, layoutKeyEvents, repeatedKeyEvents, settleDelayMs } = _internal;

const VK_SHIFT = 0x10;
const VK_OEM_3 = 0xc0;
const DOWN = 0;
const UP = 2; // KEYEVENTF_KEYUP
const EXT = 1; // KEYEVENTF_EXTENDEDKEY
const UNICODE = 4;

function fakeScan(codeUnit) {
  const ch = String.fromCharCode(codeUnit);
  if (/[a-z]/.test(ch)) return ch.toUpperCase().charCodeAt(0);
  if (/[A-Z]/.test(ch)) return 0x100 | codeUnit;
  if (/[0-9 ]/.test(ch)) return codeUnit;
  if (ch === "'") return 0xde;
  if (ch === '!') return 0x100 | 0x31;
  if (ch === '€') return 0x600 | 0x45; // Ctrl+Alt+E
  if (ch === '`') return VK_OEM_3;
  return -1;
}
const isDeadKey = (vk) => vk === VK_OEM_3;
const resolve = layoutResolver(fakeScan, isDeadKey);

// [vk, flags] per event, or ['u', unit, flags] for unicode packets.
const brief = (events) =>
  events.map(({ u: { ki } }) => (ki.dwFlags & UNICODE ? ['u', String.fromCharCode(ki.wScan), ki.dwFlags & UP] : [ki.wVk, ki.dwFlags]));

test('resolver: plain and Shift keys are typeable; AltGr, dead keys and missing characters are not', () => {
  assert.deepStrictEqual(resolve('a'.charCodeAt(0)), { vk: 0x41, shift: false });
  assert.deepStrictEqual(resolve('A'.charCodeAt(0)), { vk: 0x41, shift: true });
  assert.strictEqual(resolve('€'.charCodeAt(0)), null);
  assert.strictEqual(resolve('`'.charCodeAt(0)), null);
  assert.strictEqual(resolve('é'.charCodeAt(0)), null);
});

test('splitInsertRuns keeps order in maximal runs, with surrogate pairs in unicode runs', () => {
  const runs = splitInsertRuns('Café ok €5 😀!', resolve);
  const shape = runs.map((r) => (r.kind === 'keys' ? ['keys', r.keys.length] : ['unicode', r.text]));
  assert.deepStrictEqual(shape, [
    ['keys', 3], // Caf
    ['unicode', 'é'],
    ['keys', 4], // " ok "
    ['unicode', '€'],
    ['keys', 2], // "5 "
    ['unicode', '😀'],
    ['keys', 1], // !
  ]);
  assert.deepStrictEqual(splitInsertRuns('', resolve), []);
  assert.deepStrictEqual(splitInsertRuns('hello world', resolve).length, 1);
});

test('shifted keys are wrapped in Shift down/up', () => {
  const keys = splitInsertRuns("Hi!", resolve)[0].keys;
  assert.deepStrictEqual(brief(layoutKeyEvents(keys)), [
    [VK_SHIFT, DOWN],
    [0x48, DOWN],
    [0x48, UP],
    [VK_SHIFT, UP],
    [0x49, DOWN],
    [0x49, UP],
    [VK_SHIFT, DOWN],
    [0x31, DOWN],
    [0x31, UP],
    [VK_SHIFT, UP],
  ]);
});

test('arrows carry the extended-key flag; backspace does not', () => {
  assert.deepStrictEqual(brief(repeatedKeyEvents(0x25, 2, true)), [
    [0x25, EXT],
    [0x25, EXT | UP],
    [0x25, EXT],
    [0x25, EXT | UP],
  ]);
  assert.deepStrictEqual(brief(repeatedKeyEvents(0x08, 1)), [
    [0x08, DOWN],
    [0x08, UP],
  ]);
});

test('settle delay scales with batch size', () => {
  assert.strictEqual(settleDelayMs(2), 42);
  assert.strictEqual(settleDelayMs(200), 240);
});

function fakeWin() {
  const calls = [];
  return {
    calls,
    layouts: 0,
    layout() {
      this.layouts++;
      return 'hkl';
    },
    vkKeyScan: (unit, hkl) => (assert.strictEqual(hkl, 'hkl'), fakeScan(unit)),
    isDeadKey: (vk) => isDeadKey(vk),
    sendEvents: (events) => calls.push(brief(events)),
  };
}

test('a plan batches arrows and backspace, and paces inserted text one key per SendInput', async () => {
  const win = fakeWin();
  const plan = { steps: [{ kind: 'skip', count: 1 }, { kind: 'replace', deleteCount: 1, insertText: 'no é!' }], restoreRight: 1 };
  const result = await playEditWindows(plan, () => false, win);
  assert.deepStrictEqual(result, { aborted: false });
  assert.strictEqual(win.layouts, 1, 'layout queried once per plan');
  assert.deepStrictEqual(win.calls, [
    [[0x25, EXT], [0x25, EXT | UP]],
    [[0x08, DOWN], [0x08, UP]],
    [[0x4e, DOWN], [0x4e, UP]],
    [[0x4f, DOWN], [0x4f, UP]],
    [[0x20, DOWN], [0x20, UP]],
    [['u', 'é', 0]],
    [['u', 'é', UP]],
    [[VK_SHIFT, DOWN], [0x31, DOWN], [0x31, UP], [VK_SHIFT, UP]],
    [[0x27, EXT], [0x27, EXT | UP]],
  ]);
});

test('an abort mid-word sends nothing more', async () => {
  const win = fakeWin();
  const plan = { steps: [{ kind: 'replace', deleteCount: 0, insertText: 'hello' }], restoreRight: 2 };
  const result = await playEditWindows(plan, () => win.calls.length >= 2, win);
  assert.deepStrictEqual(result, { aborted: true });
  assert.deepStrictEqual(win.calls, [[[0x48, DOWN], [0x48, UP]], [[0x45, DOWN], [0x45, UP]]]);
});

test('an abort during a unicode run sends nothing more', async () => {
  const win = fakeWin();
  let aborted = false;
  const send = win.sendEvents;
  win.sendEvents = (events) => {
    send(events);
    if (events[0].u.ki.dwFlags & UNICODE) aborted = true; // focus moved mid-character
  };
  const plan = { steps: [{ kind: 'replace', deleteCount: 0, insertText: 'éé ok' }], restoreRight: 3 };
  const result = await playEditWindows(plan, () => aborted, win);
  assert.deepStrictEqual(result, { aborted: true });
  // The keyup still completes the character in flight; nothing after it.
  assert.deepStrictEqual(win.calls, [[['u', 'é', 0]], [['u', 'é', UP]]]);
});
