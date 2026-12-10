'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { StateController, STATES } = require('../src/state');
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

test('turns off after the timer; speech pushes it back; the hotkey turns it on again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c, seen } = make({ sleepTimerSeconds: 10 });
  c.activate();
  t.mock.timers.tick(9000);
  c.noteSpeech();
  t.mock.timers.tick(9000);
  assert.strictEqual(c.state, STATES.AWAKE, 'speech reset the timer');
  t.mock.timers.tick(1000);
  assert.strictEqual(c.state, STATES.OFF);
  c.noteSpeech(); // no effect when off
  t.mock.timers.tick(10 ** 6);
  assert.strictEqual(c.state, STATES.OFF);
  c.toggle(); // the hotkey
  assert.strictEqual(c.state, STATES.AWAKE);
  t.mock.timers.tick(10000);
  assert.strictEqual(c.state, STATES.OFF, 'the timer runs again after turning on');
  assert.deepStrictEqual(seen, ['awake', 'off', 'awake', 'off']);
});

test('only two states', () => {
  assert.deepStrictEqual(Object.values(STATES).sort(), ['awake', 'off']);
});

test('sleep timer 0 never sleeps', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c } = make({ sleepTimerSeconds: 0 });
  c.activate();
  t.mock.timers.tick(10 ** 9);
  assert.strictEqual(c.state, STATES.AWAKE);
});

test('deactivating clears the timer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c, seen } = make({ sleepTimerSeconds: 5 });
  c.activate();
  c.deactivate();
  c.activate();
  t.mock.timers.tick(4000);
  assert.strictEqual(c.state, STATES.AWAKE, 'the first timer was cleared');
  t.mock.timers.tick(1000);
  assert.strictEqual(c.state, STATES.OFF);
  assert.deepStrictEqual(seen, ['awake', 'off', 'awake', 'off']);
});

test('settings sanitize and persist', () => {
  const s = sanitize({ sleepTimerSeconds: '-4', wakeWords: ['captain'], hotkey: 7 });
  assert.strictEqual(s.sleepTimerSeconds, 0);
  assert.strictEqual('wakeWords' in s, false, 'old wake-word settings are dropped');
  assert.strictEqual(s.hotkey, DEFAULTS.hotkey);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbb-'));
  createSettingsStore(dir).update({ sleepTimerSeconds: 90 });
  assert.strictEqual(createSettingsStore(dir).get().sleepTimerSeconds, 90);
  // An old settings file with wake words still loads; they're ignored.
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ sleepTimerSeconds: 30, wakeWords: ['cap'] }));
  const old = createSettingsStore(dir).get();
  assert.strictEqual(old.sleepTimerSeconds, 30);
  assert.strictEqual('wakeWords' in old, false);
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
