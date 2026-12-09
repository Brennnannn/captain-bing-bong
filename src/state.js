'use strict';

// The app's on/off/standby state machine.
//
//   off     → awake    activate, or the hotkey
//   awake   → standby  no speech for the sleep timer
//   standby → awake    the hotkey (instant: the model stays loaded)
//   awake   → off      deactivate, or the hotkey
//   standby → off      deactivate
//
//   off:     not listening; the speech model is unloaded.
//   standby: asleep: mic off, model kept loaded, so the hotkey wakes it at once.
//   awake:   listening and typing what you say.
//
// The speech engine reports activity via noteSpeech() (resets the sleep
// timer).

const { EventEmitter } = require('node:events');

const STATES = Object.freeze({ OFF: 'off', STANDBY: 'standby', AWAKE: 'awake' });

class StateController extends EventEmitter {
  constructor({ getSettings }) {
    super();
    this.getSettings = getSettings;
    this.state = STATES.OFF;
    this.sleepTimer = null;
  }

  get isOn() {
    return this.state !== STATES.OFF;
  }

  activate() {
    if (this.isOn) return;
    // Turning it on means you're about to talk: start awake.
    this.setState(STATES.AWAKE);
  }

  deactivate() {
    this.setState(STATES.OFF);
  }

  /** Wake from standby. */
  wake() {
    if (this.state === STATES.STANDBY) this.setState(STATES.AWAKE);
  }

  /** The hotkey: off → awake, standby → awake, awake → off. */
  toggle() {
    if (this.state === STATES.AWAKE) this.deactivate();
    else this.setState(STATES.AWAKE);
  }

  /** Speech was heard while awake: push the sleep deadline back. */
  noteSpeech() {
    if (this.state === STATES.AWAKE) this.armSleepTimer();
  }

  /** Re-apply the sleep timer after a settings change. */
  settingsChanged() {
    if (this.state === STATES.AWAKE) this.armSleepTimer();
  }

  setState(next) {
    if (next === this.state) return;
    const prev = this.state;
    this.state = next;
    if (next === STATES.AWAKE) this.armSleepTimer();
    else this.clearSleepTimer();
    this.emit('change', next, prev);
  }

  armSleepTimer() {
    this.clearSleepTimer();
    const secs = this.getSettings().sleepTimerSeconds;
    if (!secs) return; // 0 = never sleep
    this.sleepTimer = setTimeout(() => this.setState(STATES.STANDBY), secs * 1000);
    if (this.sleepTimer.unref) this.sleepTimer.unref();
  }

  clearSleepTimer() {
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.sleepTimer = null;
  }
}

module.exports = { StateController, STATES };
