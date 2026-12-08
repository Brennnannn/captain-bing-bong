'use strict';

// Turns a live 16 kHz audio stream into typing edits, whisper.cpp
// stream-mode style:
//
//   - Silero VAD finds utterances (speech bounded by silence).
//   - While an utterance is in progress it's re-transcribed repeatedly; each
//     new hypothesis is diffed against what was already typed, so only the
//     changed tail is retyped ("edit" events, isFinal = false).
//   - When the utterance ends (silence) or gets too long, it's transcribed
//     once more and committed ("edit" with isFinal = true).
//
// In 'wake' mode (asleep) nothing is typed: each utterance's start is
// transcribed and emitted as "wake-text" for wake-word checking.
//
// The engine is injected so this logic is testable without a model:
//   engine.transcribe(Float32Array, { prompt }) -> Promise<string>  (cleaned text)
//   engine.vadPush(Float32Array) -> Promise<number[]>  (one prob per hop)
//   engine.vadReset() -> Promise<void>
//   engine.hopSamples  (512 for Silero)

const { EventEmitter } = require('node:events');
const { SAMPLE_RATE, STREAM } = require('./config');
const { diffTranscript } = require('../typing/diff');
const { norm } = require('./text');

const ms = (n) => Math.round((n * SAMPLE_RATE) / 1000);

class GrowableAudio {
  constructor() {
    this.buf = new Float32Array(SAMPLE_RATE * 4);
    this.length = 0;
  }
  push(chunk) {
    if (this.length + chunk.length > this.buf.length) {
      const next = new Float32Array(Math.max(this.buf.length * 2, this.length + chunk.length));
      next.set(this.buf.subarray(0, this.length));
      this.buf = next;
    }
    this.buf.set(chunk, this.length);
    this.length += chunk.length;
  }
  slice(start = 0, end = this.length) {
    return this.buf.slice(start, end);
  }
}

class Streamer extends EventEmitter {
  constructor({ engine, params = {} }) {
    super();
    this.engine = engine;
    this.p = { ...STREAM, ...params };
    this.mode = 'off';
    // These survive reset(): jobs from before a reset must stay serialized
    // behind one queue and be recognizably stale.
    this.queue = Promise.resolve(); // serialized inference + emission
    this.ingest = Promise.resolve(); // serialized VAD
    this.generation = 0; // bumped by newSegment()/off: drops stale jobs
    this.inferring = false;
    this.reset();
  }

  reset() {
    this.total = 0; // samples pushed since reset
    this.hops = 0; // VAD hops processed
    this.preroll = []; // recent chunks while not in an utterance
    this.prerollLen = 0;
    this.utt = null; // { id, audio, start, speechHops, firstHop, probs }
    this.nextId = 1;
    this.finalizedThrough = 0;
    this.lastSpeechSample = -Infinity;
    this.lastInferredLen = 0;
    this.typed = ''; // text emitted for the utterance currently being typed
    this.committed = ''; // committed text in the current target (for prompt + spacing)
    this.lastUtterance = ''; // last committed utterance's text (echo check)
  }

  /** 'listen' (awake: type), 'wake' (asleep: wake words only) or 'off'. */
  setMode(mode) {
    if (mode === this.mode) return;
    const prev = this.mode;
    // Leaving listen: commit what's in progress (while still in listen mode,
    // so it's committed as text rather than checked for wake words).
    if (prev === 'listen' && this.utt) this.finalize(this.utt.audio.length);
    this.mode = mode;
    if (mode === 'off') {
      this.generation++;
      this.reset();
      this.engine.vadReset().catch(() => {});
      return;
    }
    // Spacing/prompt context (`committed`) survives sleep → wake: you're
    // usually still in the same text field. It resets only on newSegment()
    // (focus moved) or off.
  }

  /**
   * The typist moved to a new focus target: abandon the in-progress
   * utterance (its audio was meant for the old target), start fresh, and
   * confirm with an isFinal edit once anything queued before is drained.
   */
  newSegment() {
    const gen = ++this.generation;
    this.utt = null;
    this.preroll = [];
    this.prerollLen = 0;
    this.typed = '';
    this.committed = '';
    this.lastUtterance = '';
    this.enqueue(gen, async () => this.emit('edit', { truncate: 0, append: '', isFinal: true }));
  }

  /** Feed captured audio (Float32 mono 16 kHz). Serialized internally. */
  pushAudio(chunk) {
    if (this.mode === 'off' || !chunk.length) return this.ingest;
    this.ingest = this.ingest.then(() => this.process(chunk)).catch((e) => this.emit('error', e));
    return this.ingest;
  }

  /**
   * Resolves once the inference jobs queued so far have run (and emitted
   * their edits). Unlike idle(), doesn't wait for audio that keeps arriving.
   */
  flushed() {
    return this.queue;
  }

  /** Resolves when all pushed audio and queued inference are processed. */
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
    this.total += chunk.length;

    if (this.utt) this.utt.audio.push(chunk);
    else {
      this.preroll.push(chunk);
      this.prerollLen += chunk.length;
      while (this.preroll.length > 1 && this.prerollLen - this.preroll[0].length >= ms(this.p.prerollMs)) {
        this.prerollLen -= this.preroll.shift().length;
      }
    }

    const hop = this.engine.hopSamples;
    for (const prob of probs) {
      const hopIndex = this.hops++;
      const speech = prob >= this.p.vadThreshold;
      if (speech && !this.utt) this.startUtterance(hopIndex);
      if (!this.utt) continue;
      this.utt.probs.push(prob);
      if (!speech) continue;
      this.lastSpeechSample = (hopIndex + 1) * hop;
      this.utt.speechHops++;
      this.emit('speech');
    }

    if (!this.utt) return;

    const silence = this.total - this.lastSpeechSample;
    if (silence >= ms(this.p.endSilenceMs)) {
      // End the utterance where the silence began (plus a little tail).
      const end = Math.min(this.utt.audio.length, this.lastSpeechSample - this.utt.start + ms(150));
      this.finalize(end);
      return;
    }

    if (this.utt.audio.length >= this.p.maxUtteranceSec * SAMPLE_RATE) {
      this.splitLongUtterance();
      return;
    }

    if (this.mode === 'listen') this.kickInterim();
  }

  startUtterance(firstHop) {
    // The preroll already includes the current chunk.
    const audio = new GrowableAudio();
    for (const c of this.preroll) audio.push(c);
    this.preroll = [];
    this.prerollLen = 0;
    const start = this.total - audio.length; // absolute sample index of audio[0]
    this.utt = { id: this.nextId++, audio, start, speechHops: 0, firstHop, probs: [] };
    this.lastInferredLen = 0;
  }

  /** Cut at the quietest point in the last few seconds; commit the first part. */
  splitLongUtterance() {
    const { utt } = this;
    const hop = this.engine.hopSamples;
    const len = utt.audio.length;
    const searchFrom = len - 4 * SAMPLE_RATE;
    const searchTo = len - ms(300);
    let bestHop = -1;
    let bestProb = Infinity;
    utt.probs.forEach((prob, i) => {
      const at = (utt.firstHop + i) * hop - utt.start; // hop start, relative to utterance
      if (at >= searchFrom && at <= searchTo && prob < bestProb) {
        bestProb = prob;
        bestHop = i;
      }
    });
    const cut = bestHop >= 0 ? (utt.firstHop + bestHop) * hop - utt.start : searchTo;
    const rest = utt.audio.slice(cut);
    const restProbs = bestHop >= 0 ? utt.probs.slice(bestHop) : [];
    this.finalize(cut);
    // Carry the remainder into a new utterance (no gap, no overlap).
    const audio = new GrowableAudio();
    audio.push(rest);
    this.utt = {
      id: this.nextId++,
      audio,
      start: utt.start + cut,
      speechHops: restProbs.filter((p) => p >= this.p.vadThreshold).length,
      firstHop: bestHop >= 0 ? utt.firstHop + bestHop : Math.ceil((utt.start + cut) / hop),
      probs: restProbs,
    };
    this.lastInferredLen = 0;
  }

  enqueue(gen, job) {
    this.queue = this.queue
      .then(() => (gen === this.generation ? job() : undefined))
      .catch((e) => this.emit('error', e));
    return this.queue;
  }

  kickInterim() {
    const { utt } = this;
    if (this.inferring || !utt) return;
    if (utt.audio.length - this.lastInferredLen < ms(this.p.stepMs)) return;
    if (utt.speechHops * this.engine.hopSamples < ms(this.p.minSpeechMs)) return;

    this.inferring = true;
    const id = utt.id;
    const audio = utt.audio.slice();
    this.lastInferredLen = audio.length;
    const gen = this.generation;
    this.enqueue(gen, async () => {
      if (gen !== this.generation || this.finalizedThrough >= id) return; // already committed
      const raw = await this.engine.transcribe(audio, { prompt: this.promptText() });
      if (gen !== this.generation || this.finalizedThrough >= id || this.mode !== 'listen') return;
      this.emitText(this.dropEcho(raw, utt.speechHops), false);
    }).finally(() => {
      this.inferring = false;
      // More audio may have arrived while we were busy.
      if (this.utt && this.mode === 'listen') this.kickInterim();
    });
  }

  finalize(endSample) {
    const { utt } = this;
    this.utt = null;
    if (!utt) return;
    const id = utt.id;
    const enough = utt.speechHops * this.engine.hopSamples >= ms(this.p.minSpeechMs);
    const gen = this.generation;

    if (this.mode === 'wake') {
      if (!enough) return;
      const audio = utt.audio.slice(0, Math.min(endSample, this.p.wakeWindowSec * SAMPLE_RATE));
      this.enqueue(gen, async () => {
        const text = await this.engine.transcribe(audio, { prompt: this.wakePrompt || '' });
        if (gen === this.generation && text) this.emit('wake-text', text);
      });
      return;
    }

    const audio = enough ? utt.audio.slice(0, endSample) : null;
    this.enqueue(gen, async () => {
      const raw = audio ? await this.engine.transcribe(audio, { prompt: this.promptText() }) : '';
      const text = this.dropEcho(raw, utt.speechHops);
      this.finalizedThrough = Math.max(this.finalizedThrough || 0, id);
      if (gen !== this.generation) return;
      this.emitText(text, true);
      if (text) {
        this.committed = (this.committed + ' ' + text).trim();
        this.lastUtterance = text;
      }
      this.typed = '';
    });
  }

  /** Text for the current utterance → minimal edit against what's typed. */
  emitText(text, isFinal) {
    const display = text ? (this.committed ? ' ' : '') + text : '';
    const hadText = this.typed !== '';
    const { truncate, append, keep } = diffTranscript(this.typed, display);
    this.typed = display;
    // An empty utterance that never typed anything emits nothing.
    if (truncate || append || (isFinal && hadText)) this.emit('edit', { truncate, append, keep, isFinal });
  }

  /**
   * Whisper is given the previous text as a prompt, and on a breath, click
   * or other near-silence it sometimes just repeats the prompt's last
   * sentence back ("Solved." … "Solved."). A short utterance whose text is
   * exactly the previous utterance again is treated as that echo.
   */
  dropEcho(text, speechHops) {
    if (!text || !this.lastUtterance) return text;
    const speechMs = (speechHops * this.engine.hopSamples * 1000) / SAMPLE_RATE;
    if (speechMs >= this.p.echoMaxSpeechMs) return text;
    const key = (t) => t.split(/\s+/).map(norm).filter(Boolean).join(' ');
    return key(text) === key(this.lastUtterance) ? '' : text;
  }

  promptText() {
    return this.committed.slice(-this.p.promptChars);
  }

  setWakeWords(words) {
    this.wakePrompt = words.join(', ');
  }
}

module.exports = { Streamer };
