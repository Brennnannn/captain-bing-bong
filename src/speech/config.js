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

module.exports = { MODELS, SAMPLE_RATE, STREAM };
