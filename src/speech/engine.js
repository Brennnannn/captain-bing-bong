'use strict';

// whisper.cpp (via @fugood/whisper.node) + Silero VAD, behind the small
// interface Streamer expects.

const { logger } = require('../typing/logger');
const { SAMPLE_RATE, STREAM } = require('./config');
const { cleanTranscript } = require('./text');

// GPU builds to try first, per platform. macOS's default build uses Metal;
// on Windows/Linux the default build is CPU-only, so try Vulkan first.
function variantsToTry() {
  if (process.platform === 'darwin') return ['default'];
  return ['vulkan', 'default'];
}

// Large-v3-turbo repeats itself ("A. B. A. B.") when the encoder context is
// shrunk to just fit the audio; ~2x the audio length was reliable in
// testing. Shrinking it at all is what makes short windows fast.
function audioCtxFor(samples) {
  const ctx = Math.ceil(((samples / SAMPLE_RATE) * 100) / 64) * 64; // 50 ctx per second, x2
  return Math.max(384, Math.min(1500, ctx));
}

async function createEngine({ whisperPath, vadPath }) {
  const whisperNode = require('@fugood/whisper.node');

  let whisper = null;
  let variant = null;
  let lastError = null;
  for (const v of variantsToTry()) {
    try {
      whisper = await whisperNode.initWhisper({ filePath: whisperPath, useGpu: true }, v);
      variant = v;
      break;
    } catch (error) {
      lastError = error;
      logger.warn('speech: whisper init failed for variant', { variant: v, error: String(error) });
    }
  }
  if (!whisper) throw lastError || new Error('Could not load Whisper');
  logger.info('speech: whisper loaded', { variant });

  const vad = await whisperNode.initWhisperVad({ filePath: vadPath, nThreads: 1 }, variant);
  let vadStream = await vad.createStream();

  return {
    variant,
    hopSamples: 512,

    async vadPush(chunk) {
      const probs = await vadStream.push(chunk);
      return Array.from(probs || []);
    },

    async vadReset() {
      await vadStream.reset();
    },

    /** Transcribe Float32 16 kHz mono audio; returns cleaned text ('' for none). */
    async transcribe(audio, { prompt = '' } = {}) {
      const seconds = audio.length / SAMPLE_RATE;
      const { promise } = whisper.transcribeData(audio, {
        language: STREAM.language,
        temperature: 0,
        temperatureInc: 0, // no slow fallback re-decodes
        singleSegment: true,
        // Tunings from whisper.cpp's stream mode: never emit [MUSIC] / ♪ /
        // (silence) style tokens or a blank first token, and treat decodes the
        // model finds unlikely as silence rather than hallucinated text.
        suppressNst: true,
        suppressBlank: true,
        noSpeechThold: 0.6,
        maxTokens: Math.ceil(seconds * 6) + 16, // bounds decoder loops
        audioCtx: audioCtxFor(audio.length),
        prompt,
      });
      const result = await promise;
      if (result.isAborted) return '';
      const segments = result.segments || [];
      // Drop decodes the model itself thinks are non-speech.
      if (segments.length && segments.every((s) => (s.noSpeechProb ?? 0) > 0.6)) return '';
      return cleanTranscript(result.result || '');
    },

    async release() {
      try {
        await vadStream.release();
      } catch {}
      try {
        await vad.release();
      } catch {}
      try {
        await whisper.release();
      } catch {}
      vadStream = null;
    },
  };
}

module.exports = { createEngine, audioCtxFor };
