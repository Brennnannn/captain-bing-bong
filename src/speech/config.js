'use strict';

// Model files are downloaded when the app first opens into <userData>/models and
// verified against these SHA-256 hashes (from Hugging Face's LFS metadata).
const MODELS = Object.freeze({
  whisper: {
    name: 'Whisper large-v3-turbo (q5_0)',
    file: 'ggml-large-v3-turbo-q5_0.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
    sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
    size: 574041195,
  },
  vad: {
    name: 'Silero VAD v6.2.0',
    file: 'ggml-silero-v6.2.0.bin',
    url: 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin',
    sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987',
    size: 885098,
  },
});

const SAMPLE_RATE = 16000;

// Nemotron recognizer, run in the speech worker (src/speech/worker.js).
const RECOGNIZER = Object.freeze({
  chunkMs: 560, // the export's chunk size (informational; it's baked into the model)
  numThreads: 0, // 0 = min(4, cores / 2), chosen by the worker
  tailSec: 1.2, // silence fed before inputFinished() so the last words get decoded
});

// Silero VAD settings for sherpa-onnx's Vad (in the worker). It reports
// speech/no speech per 512-sample hop rather than probabilities, so the
// streamer sees 1/0 and STREAM.vadThreshold still applies. STREAM.endSilenceMs
// remains what ends an utterance, so sherpa's own hangover is kept short.
const VAD = Object.freeze({
  threshold: 0.5,
  minSilenceDuration: 0.1, // s
  minSpeechDuration: 0.1, // s
  maxSpeechDuration: 600, // s; keeps sherpa's forced split out of the streamer's way
});

// Streaming parameters. whisper.cpp's `stream` example re-transcribes a
// sliding window on a fixed step; here the window is the current utterance
// (bounded by VAD silences and maxUtteranceSec) and it's re-transcribed
// back-to-back as soon as the previous pass finishes and at least stepMs of
// new audio has arrived — so latency tracks what the hardware can do.
const STREAM = Object.freeze({
  language: 'en',
  vadThreshold: 0.5, // speech probability that counts as speech
  endSilenceMs: 600, // silence that ends an utterance (commits its text)
  prerollMs: 300, // audio kept from before speech starts, so the first word isn't clipped
  minSpeechMs: 250, // utterances with less speech than this are ignored (clicks, coughs)
  maxUtteranceSec: 12, // longer utterances are split at the quietest recent point
  stepMs: 400, // minimum new audio before re-transcribing an utterance in progress
  wakeWindowSec: 4, // while asleep, only the start of an utterance is checked for wake words
  promptChars: 200, // committed text passed back as the prompt, for continuity
  echoMaxSpeechMs: 600, // a repeat of the previous utterance with less speech than this is a prompt echo (breaths, clicks)
});

module.exports = { MODELS, SAMPLE_RATE, STREAM, RECOGNIZER, VAD };
