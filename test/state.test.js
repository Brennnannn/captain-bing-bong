'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { StateController, STATES } = require('../src/state');
const { findWakeWord } = require('../src/wake');
const { sanitize, DEFAULTS, createSettingsStore } = require('../src/settings');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const make = (over = {}) => {
  const s = { ...DEFAULTS, ...over };
  const c = new StateController({ getSettings: () => s });
  const seen = [];
  c.on('change', (to) => seen.push(to));
  return { c, s, seen };
};

test('activate starts awake; toggle turns off', () => {
  const { c, seen } = make();
  c.toggle();
  assert.strictEqual(c.state, STATES.AWAKE);
  c.toggle();
  assert.strictEqual(c.state, STATES.OFF);
  assert.deepStrictEqual(seen, ['awake', 'off']);
});

test('sleeps after the timer, speech pushes it back, wake word wakes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c } = make({ sleepTimerSeconds: 10 });
  c.activate();
  t.mock.timers.tick(9000);
  c.noteSpeech();
  t.mock.timers.tick(9000);
  assert.strictEqual(c.state, STATES.AWAKE, 'speech reset the timer');
  t.mock.timers.tick(1000);
  assert.strictEqual(c.state, STATES.ACTIVATED);
  assert.strictEqual(c.heardText('just chatting'), false);
  assert.strictEqual(c.heardText('Hey, Captain!'), true);
  assert.strictEqual(c.state, STATES.AWAKE);
});

test('sleep timer 0 never sleeps; wake words ignored when off or awake', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c } = make({ sleepTimerSeconds: 0 });
  assert.strictEqual(c.heardText('captain'), false);
  assert.strictEqual(c.state, STATES.OFF);
  c.activate();
  t.mock.timers.tick(10 ** 9);
  assert.strictEqual(c.state, STATES.AWAKE);
  assert.strictEqual(c.heardText('captain'), false);
});

test('deactivating while asleep clears everything', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c } = make({ sleepTimerSeconds: 5 });
  c.activate();
  t.mock.timers.tick(5000);
  c.deactivate();
  assert.strictEqual(c.state, STATES.OFF);
  assert.strictEqual(c.heardText('captain'), false);
});

test('wake word matching: whole words, case/accents/punctuation-insensitive', () => {
  const words = ['bing bong', 'Captain'];
  assert.strictEqual(findWakeWord('Bing-bong! you there?', words), 'bing bong');
  assert.strictEqual(findWakeWord('CAPTAIN.', words), 'Captain');
  assert.strictEqual(findWakeWord('captaincy is hard', words), null);
  assert.strictEqual(findWakeWord('bingbong', words), null);
  assert.strictEqual(findWakeWord('olé', ['ole']), 'ole');
});

test('settings sanitize and persist', () => {
  const s = sanitize({ sleepTimerSeconds: '-4', wakeWords: [' Hey  you ', 'hey you', 3, ''], hotkey: 7 });
  assert.strictEqual(s.sleepTimerSeconds, 0);
  assert.deepStrictEqual(s.wakeWords, ['Hey you']);
  assert.strictEqual(s.hotkey, DEFAULTS.hotkey);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbb-'));
  createSettingsStore(dir).update({ sleepTimerSeconds: 90 });
  assert.strictEqual(createSettingsStore(dir).get().sleepTimerSeconds, 90);
  assert.deepStrictEqual(createSettingsStore(dir).get().wakeWords, DEFAULTS.wakeWords);
});

test('sanitize: mic selection', () => {
  assert.deepStrictEqual(
    [sanitize({}).micDeviceId, sanitize({}).micLabel],
    ['', '']
  );
  const s = sanitize({ micDeviceId: 'abc', micLabel: '  USB Mic  ' });
  assert.strictEqual(s.micDeviceId, 'abc');
  assert.strictEqual(s.micLabel, 'USB Mic');
  // Back to default clears the label.
  assert.strictEqual(sanitize({ micDeviceId: '' }, s).micLabel, '');
  // Junk is ignored.
  assert.strictEqual(sanitize({ micDeviceId: 42 }, s).micDeviceId, 'abc');
});
