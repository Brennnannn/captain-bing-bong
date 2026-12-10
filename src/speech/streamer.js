'use strict';

// Turns a live 16 kHz audio stream into typing edits, using a streaming
// recognizer (Nemotron, through engine.js):
//
//   - Silero VAD finds utterances (speech bounded by silence).
//   - Each utterance is one recognizer stream: it opens with a little audio
//     from before the speech (preroll), every chunk is fed as it arrives, and
//     the recognizer's growing partial text is diffed against what's already
//     typed, so only the changed tail is retyped ("edit", isFinal = false).
//   - When the utterance ends (silence) or runs too long, the stream is
//     finished and its final text committed ("edit" with isFinal = true).
//
// Modes: 'listen' (awake: type), 'standby' (asleep: the mic is off, audio is
// ignored, but spacing context is kept for when it wakes) and 'off'.
//
// The engine is injected so this logic is testable without a model:
//   engine.hopSamples                       512 (one VAD value per hop)
//   engine.vadPush(Float32Array) -> Promise<number[]>
//   engine.vadReset() -> Promise<void>
//   engine.begin(id, preroll) / feed(id, chunk) / cancel(id)
//   engine.end(id) -> Promise<string>       final text
//   engine.on('partial', ({ id, text }))

const { EventEmitter } = require('node:events');
const { SAMPLE_RATE, STREAM } = require('./config');
const { planEdit } = require('../typing/diff');

const ms = (n) => Math.round((n * SAMPLE_RATE) / 1000);

function concat(chunks, length) {
  const out = new Float32Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

class Streamer extends EventEmitter {
  constructor({ engine, params = {} }) {
    super();
    this.engine = engine;
    this.p = { ...STREAM, ...params };
    this.mode = 'off';
    // These survive reset(): jobs from before a reset must stay serialized
    // behind one queue and be recognizably stale, and utterance ids are never
    // reused, so a late partial can't be mistaken for a newer utterance's.
    this.queue = Promise.resolve(); // serialized emission (partials and finals, in order)
    this.ingest = Promise.resolve(); // serialized VAD
    this.generation = 0; // bumped by newSegment()/off: drops stale jobs
    this.nextId = 1;
    this.finalizedThrough = 0; // highest utterance id that was ended or cancelled
    this.reset();
    if (typeof engine.on === 'function') engine.on('partial', (p) => this.onPartial(p));
  }

  reset() {
    this.total = 0; // samples processed since reset
    this.typed = ''; // text emitted for the utterance currently being typed
    this.lastPartial = ''; // its latest partial text, kept in case end() fails
    this.committed = ''; // committed text in the current target (for spacing)
    this.resetCapture();
  }

  /** Forget the audio context: preroll, utterance, silence tracking. */
  resetCapture() {
    this.preroll = []; // recent chunks while not in an utterance
    this.prerollLen = 0;
    this.utt = null; // { id, samples, speechHops, partial }
    this.lastSpeechSample = -Infinity;
  }

  /** 'listen' (awake: type), 'standby' (asleep: keep spacing, ignore audio) or 'off'. */
  setMode(mode) {
    if (mode === this.mode) return;
    // Leaving listen: commit what's in progress, unless turning off (that's
    // deliberate: drop it).
    if (this.utt) {
      if (mode === 'off') this.cancelUtterance();
      else this.finalize();
    }
    this.mode = mode;
    if (mode === 'off') {
      this.generation++;
      this.reset();
      this.engine.vadReset().catch(() => {});
    } else if (mode === 'standby') {
      // The mic stops: there will be a gap in the audio.
      this.resetCapture();
      this.engine.vadReset().catch(() => {});
    }
    // Spacing context (`committed`) survives standby → listen: you're
    // usually still in the same text field. It resets only on newSegment()
    // (focus moved) or off.
  }

  /**
   * The typist moved to a new focus target: abandon the in-progress
   * utterance (its audio was meant for the old target), start fresh, and
   * confirm with an isFinal edit once anything queued before is drained.
   */
  newSegment() {
    this.cancelUtterance();
    const gen = ++this.generation;
    this.preroll = [];
    this.prerollLen = 0;
    this.typed = '';
    this.lastPartial = '';
    this.committed = '';
    this.enqueue(gen, async () => this.emit('edit', { steps: [], restoreRight: 0, isFinal: true }));
  }

  /** Feed captured audio (Float32 mono 16 kHz). Serialized internally. */
  pushAudio(chunk) {
    if (this.mode !== 'listen' || !chunk.length) return this.ingest;
    this.ingest = this.ingest.then(() => this.process(chunk)).catch((e) => this.emit('error', e));
    return this.ingest;
  }

  /**
   * Resolves once the emission jobs queued so far have run (and emitted
   * their edits). Unlike idle(), doesn't wait for audio that keeps arriving.
   */
  flushed() {
    return this.queue;
  }

  /** Resolves when all pushed audio and queued jobs (final texts included) are processed. */
  async idle() {
    await this.ingest;
    let q;
    do {
      q = this.queue;
      await q;
    } while (q !== this.queue);
  }

  async process(chunk) {
    const probs = await this.engine.vadPush(chunk);
    if (this.mode !== 'listen') return; // went to standby/off while the VAD ran
    this.total += chunk.length;

    if (this.utt) this.feed(chunk);
    else {
      this.preroll.push(chunk);
      this.prerollLen += chunk.length;
      while (this.preroll.length > 1 && this.prerollLen - this.preroll[0].length >= ms(this.p.prerollMs)) {
        this.prerollLen -= this.preroll.shift().length;
      }
    }

    // Hop positions are approximate within the chunk (the VAD carries partial
    // hops over), which is fine at this resolution.
    const hop = this.engine.hopSamples;
    let pause = false;
    probs.forEach((prob, i) => {
      const speech = prob >= this.p.vadThreshold;
      if (!speech) pause = true;
      if (speech && !this.utt) this.startUtterance();
      if (!this.utt || !speech) return;
      this.lastSpeechSample = this.total - (probs.length - 1 - i) * hop;
      this.utt.speechHops++;
      this.emit('speech');
    });

    const { utt } = this;
    if (!utt) return;

    if (this.total - this.lastSpeechSample >= ms(this.p.endSilenceMs)) {
      this.finalize();
      return;
    }

    const len = utt.samples / SAMPLE_RATE;
    if (len >= this.p.hardMaxUtteranceSec) {
      // No pause for a long time: cut here (a word may be split) and carry on
      // in a new stream straight away.
      this.finalize();
      this.startUtterance({ preroll: false });
      return;
    }
    if (len >= this.p.maxUtteranceSec && pause) {
      // Long enough: end at this pause. The next speech starts a new stream.
      this.finalize();
      return;
    }

    if (utt.partial != null && this.speechEnough(utt)) this.queuePartial(utt.id, utt.partial);
  }

  startUtterance({ preroll = true } = {}) {
    const id = this.nextId++;
    const audio = preroll ? concat(this.preroll, this.prerollLen) : null;
    this.preroll = [];
    this.prerollLen = 0;
    this.utt = { id, samples: audio ? audio.length : 0, speechHops: 0, partial: null };
    this.engine.begin(id, audio);
  }

  feed(chunk) {
    this.utt.samples += chunk.length;
    this.engine.feed(this.utt.id, chunk);
  }

  speechEnough(utt) {
    return utt.speechHops * this.engine.hopSamples >= ms(this.p.minSpeechMs);
  }

  /** A partial from the engine: type it if it's for the current utterance. */
  onPartial({ id, text }) {
    const { utt } = this;
    if (!utt || id !== utt.id || this.mode !== 'listen') return;
    // Hold partials back until there's been enough speech to count as an
    // utterance (a cough shouldn't flash text); process() sends it later.
    if (!this.speechEnough(utt)) {
      utt.partial = text;
      return;
    }
    this.queuePartial(id, text);
  }

  queuePartial(id, text) {
    if (this.utt && this.utt.id === id) this.utt.partial = null;
    const gen = this.generation;
    this.enqueue(gen, async () => {
      if (this.finalizedThrough >= id || this.mode !== 'listen') return;
      this.lastPartial = text;
      this.emitText(text, false);
    });
  }

  enqueue(gen, job) {
    this.queue = this.queue
      .then(() => (gen === this.generation ? job() : undefined))
      .catch((e) => this.emit('error', e));
    return this.queue;
  }

  /** Drop the utterance in progress without typing anything more for it. */
  cancelUtterance() {
    const { utt } = this;
    if (!utt) return;
    this.utt = null;
    this.finalizedThrough = Math.max(this.finalizedThrough, utt.id);
    this.engine.cancel(utt.id);
  }

  /** End the utterance in progress and commit its final text. */
  finalize() {
    const { utt } = this;
    if (!utt) return;
    this.utt = null;
    this.finalizedThrough = Math.max(this.finalizedThrough, utt.id);
    const gen = this.generation;

    let ending = null;
    if (this.speechEnough(utt)) {
      // Ask now, so the worker starts draining at once; the job below waits
      // its turn to emit. A job dropped as stale must not leave the rejection
      // unhandled.
      ending = this.engine.end(utt.id);
      ending.catch(() => {});
    } else {
      this.engine.cancel(utt.id); // clicks, coughs
    }

    this.enqueue(gen, async () => {
      let text = '';
      if (ending) {
        try {
          text = await ending;
        } catch (error) {
          // The worker died mid-utterance: keep what was already typed.
          this.emit('error', error);
          text = this.lastPartial;
        }
      }
      if (gen !== this.generation) return;
      this.emitText(text, true);
      if (text) this.committed = (this.committed + ' ' + text).trim();
      this.typed = '';
      this.lastPartial = '';
    });
  }

  /**
   * Text for the current utterance → an edit plan against what's typed.
   * Only the changed runs are retyped; unchanged text between them is
   * stepped over with arrow keys (see typing/diff.js).
   */
  emitText(text, isFinal) {
    const display = text ? (this.committed ? ' ' : '') + text : '';
    const hadText = this.typed !== '';
    const { steps, restoreRight } = planEdit(this.typed, display);
    this.typed = display;
    // An empty utterance that never typed anything emits nothing.
    if (steps.length || (isFinal && hadText)) this.emit('edit', { steps, restoreRight, isFinal });
  }
}

module.exports = { Streamer };
