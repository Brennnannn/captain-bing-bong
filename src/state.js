'use strict';

// The app's on/off/asleep state machine.
//
//   off ──activate──▶ awake ──(no speech for sleep timer)──▶ activated
//    ▲                  ▲                                       │
//    └──deactivate──────┴────────────── wake word ◀─────────────┘
//
//   off:       not listening.
//   activated: on, but asleep — only listening for a wake word.
//   awake:     listening and typing what you say.
//
// The speech engine reports activity via noteSpeech() (resets the sleep
// timer) and heardText() (checks for wake words while asleep).

const { EventEmitter } = require('node:events');
const { findWakeWord } = require('./wake');

const STATES = Object.freeze({ OFF: 'off', ACTIVATED: 'activated', AWAKE: 'awake' });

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

  toggle() {
    if (this.isOn) this.deactivate();
    else this.activate();
  }

  /** Speech was heard while awake: push the sleep deadline back. */
  noteSpeech() {
    if (this.state === STATES.AWAKE) this.armSleepTimer();
  }

  /**
   * Text from the speech engine. While asleep, a wake word wakes us.
   * Returns true if this text woke the system.
   */
  heardText(text) {
    if (this.state !== STATES.ACTIVATED) return false;
    if (!findWakeWord(text, this.getSettings().wakeWords)) return false;
    this.setState(STATES.AWAKE);
    return true;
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
    this.sleepTimer = setTimeout(() => this.setState(STATES.ACTIVATED), secs * 1000);
    if (this.sleepTimer.unref) this.sleepTimer.unref();
  }

  clearSleepTimer() {
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.sleepTimer = null;
  }
}

module.exports = { StateController, STATES };
