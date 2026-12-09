'use strict';

// Ties mic capture → Streamer (VAD + Nemotron, via the speech worker) →
// typing, driven by the app state:
//   off       mic off, model unloaded
//   standby   mic off, model kept loaded (the hotkey wakes it at once)
//   awake     mic on, streaming transcription into the focused app

const path = require('node:path');
const { EventEmitter } = require('node:events');
const { logger } = require('../typing/logger');
const typing = require('../typing');
const { MODELS, RECOGNIZER_NAME } = require('./config');
const { ensureModel, hasModel } = require('./models');
const { createEngine } = require('./engine');
const { Streamer } = require('./streamer');
const { MicCapture } = require('./capture');
const { STATES } = require('../state');

class SpeechService extends EventEmitter {
  constructor({ controller, getSettings, modelsDir }) {
    super();
    this.controller = controller;
    this.getSettings = getSettings;
    this.modelsDir = modelsDir;
    this.engine = null;
    this.streamer = null;
    this.mic = new MicCapture();
    this.mic.setDevice(this.micFromSettings());
    this.status = { phase: 'idle' };
    this.syncing = Promise.resolve();
    this.downloading = null; // shared by prefetch() and load()

    this.mic.on('audio', (chunk) => this.streamer && this.streamer.pushAudio(chunk));
    this.mic.on('status', (s) => {
      if (!s.ok) this.setStatus({ phase: 'error', message: `Microphone: ${s.error}` });
      else if (this.status.phase === 'error' && this.engine) this.setStatus({ phase: 'ready', variant: this.engine.variant });
    });
  }

  setStatus(status) {
    this.status = status;
    this.emit('status', status);
  }

  /** Bring capture/model/typing in line with the controller state. Serialized. */
  sync() {
    this.syncing = this.syncing.then(() => this.apply()).catch((error) => {
      logger.error('speech: sync failed', error);
      this.setStatus({ phase: 'error', message: String(error.message || error) });
    });
    return this.syncing;
  }

  async apply() {
    const state = this.controller.state;

    if (state === STATES.OFF) {
      // Turning off is deliberate: stop typing immediately.
      this.mic.stop();
      if (typing.isSessionActive()) typing.stopSession();
      if (this.streamer) this.streamer.setMode('off');
      if (this.engine) {
        if (this.streamer) await this.streamer.idle();
        await this.engine.release();
        this.engine = null;
        this.streamer = null;
        logger.info('speech: model unloaded');
      }
      if (this.status.phase !== 'error') this.setStatus({ phase: 'idle' });
      return;
    }

    if (!this.engine) {
      await this.load();
      // The state may have changed while downloading/loading.
      if (this.controller.state !== state) return this.apply();
    }

    // The typing session (and its focus tracking) runs whenever we're on,
    // standby included: only 'listen' mode emits text, but focus changes
    // during standby still need to reset spacing for the next field. It also
    // means the final text of an utterance cut short by standby still gets
    // typed.
    if (!typing.isSessionActive()) {
      await typing.startSession({ onSegmentRequested: () => this.streamer && this.streamer.newSegment() });
    }
    if (state === STATES.STANDBY) {
      this.mic.stop();
      this.streamer.setMode('standby'); // commits the utterance in progress
      return;
    }
    this.streamer.setMode('listen');
    await this.mic.start();
  }

  /** Download any missing models. Concurrent callers share one download. Resolves to file paths by key. */
  ensureModels() {
    if (!this.downloading) {
      this.downloading = (async () => {
        // One progress bar for all the files (the encoder is ~95% of it).
        const total = Object.values(MODELS).reduce((sum, spec) => sum + spec.size, 0);
        let done = 0;
        const files = {};
        for (const [key, spec] of Object.entries(MODELS)) {
          files[key] = await ensureModel(spec, this.modelsDir, {
            onProgress: (received) => {
              this.setStatus({ phase: 'downloading', received: done + received, total, name: RECOGNIZER_NAME });
            },
          });
          done += spec.size;
        }
        return files;
      })().finally(() => {
        this.downloading = null;
      });
    }
    return this.downloading;
  }

  /**
   * Fetch the models in the background as soon as the app opens, so they're
   * ready by the first activation. Emits 'downloaded' if anything was fetched.
   */
  async prefetch() {
    if (Object.values(MODELS).every((spec) => hasModel(spec, this.modelsDir))) return;
    logger.info('speech: downloading models in the background');
    try {
      await this.ensureModels();
      logger.info('speech: models downloaded');
      // If the user activated meanwhile, load() has taken over the status.
      if (this.controller.state === STATES.OFF) this.setStatus({ phase: 'idle' });
      this.emit('downloaded');
    } catch (error) {
      logger.error('speech: background download failed', error);
      // Activating retries (and resumes) the download.
      if (this.controller.state === STATES.OFF) {
        this.setStatus({ phase: 'error', message: `Couldn’t download the speech model: ${error.message}. Activate to try again.` });
      }
    }
  }

  async load() {
    const files = await this.ensureModels();
    this.setStatus({ phase: 'loading', name: RECOGNIZER_NAME });
    const engine = await createEngine({ modelPaths: files });
    engine.on('error', (error) => this.engineError(engine, error));
    this.engine = engine;
    this.streamer = new Streamer({ engine });
    this.streamer.on('edit', ({ truncate, append, isFinal, keep }) => typing.queueEdit(truncate, append, isFinal, keep));
    this.streamer.on('speech', () => this.controller.noteSpeech());
    this.streamer.on('error', (error) => {
      // Once the worker has died every chunk fails the same way; engineError()
      // has already reported it.
      if (engine.ready) logger.error('speech: streamer error', error);
    });
    this.setStatus({ phase: 'ready', variant: this.engine.variant });
  }

  /**
   * The speech worker crashed (or reported an error no call owns). A crash
   * turns the app off with an error status; one hotkey press reloads.
   */
  engineError(engine, error) {
    if (engine !== this.engine) return;
    if (engine.ready) {
      logger.warn('speech: engine error', error);
      return;
    }
    logger.error('speech: engine stopped', error);
    this.setStatus({ phase: 'error', message: 'The speech engine stopped unexpectedly. Turn it on again to restart.' });
    this.controller.deactivate();
  }

  micFromSettings() {
    const { micDeviceId, micLabel } = this.getSettings();
    return micDeviceId ? { deviceId: micDeviceId, label: micLabel } : null;
  }

  settingsChanged() {
    this.mic.setDevice(this.micFromSettings());
  }

  async shutdown() {
    this.mic.destroy();
    if (this.engine) await this.engine.release().catch(() => {});
  }
}

function modelsDirFor(userData) {
  return path.join(userData, 'models');
}

module.exports = { SpeechService, modelsDirFor };
