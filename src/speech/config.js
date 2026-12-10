'use strict';

// Model files are downloaded when the app first opens into <userData>/models and
// verified against these SHA-256 hashes. The recognizer is NVIDIA Nemotron 3.5
// ASR Streaming 0.6B (OpenMDW-1.1), k2-fsa's sherpa-onnx int8 export with a
// 560 ms chunk; the VAD is sherpa-onnx's Silero export.
const NEMOTRON_REPO =
  'https://huggingface.co/csukuangfj2/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11/resolve/ab43d895f5985b1bbab8b6eac8607fcdc05343f3';
const NEMOTRON_DIR = 'nemotron-3.5-560ms-int8';
const RECOGNIZER_NAME = 'Nemotron 3.5 ASR (int8, 560 ms)';

const nemotron = (key, file, size, sha256) => ({
  name: `${RECOGNIZER_NAME} ${key}`,
  file: `${NEMOTRON_DIR}/${file}`,
  url: `${NEMOTRON_REPO}/${file}`,
  sha256,
  size,
});

const MODELS = Object.freeze({
  encoder: nemotron('encoder', 'encoder.int8.onnx', 657601403, '012e9321373af99021415e0b0eb3ec827b4be3153be6f30d9b448fe65e896e68'),
  decoder: nemotron('decoder', 'decoder.int8.onnx', 14978075, '19f9c98fc6d0a2c33a65a43b36fdb2e914c26c0aa9764be3aebc502a1e982fb0'),
  joiner: nemotron('joiner', 'joiner.int8.onnx', 9504438, '4101c7c679a0bc30483794b27a059e34e79232aa2068d78d51231a22c8b0d7ce'),
  tokens: nemotron('tokens', 'tokens.txt', 131440, '729cc103155bafa785f9cd45746cd41cabe97eab7182fc04d594129587958f8a'),
  vad: {
    name: 'Silero VAD',
    file: 'silero_vad.onnx',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
    sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
    size: 643854,
  },
});

const SAMPLE_RATE = 16000;

// Nemotron recognizer, run in the speech worker (src/speech/worker.js).
const RECOGNIZER = Object.freeze({
  chunkMs: 560, // the export's chunk size (informational; it's baked into the model)
  numThreads: 0, // 0 = min(4, cores / 2), chosen by the worker
  tailSec: 1.2, // silence fed before inputFinished() so the last words get decoded
  // Beam search, not greedy. Greedy can run away on repeated words (clip 07,
  // "555-0142", typed twelve fives); beam search compares whole hypotheses
  // and prunes the runaway. Costs ~12% more compute and is more likely to
  // drop a lone, unusual word. See Phase 4 results in the build plan.
  decodingMethod: 'modified_beam_search',
  maxActivePaths: 4,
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

// Streaming parameters (see streamer.js). Each utterance, bounded by VAD
// silences, is one recognizer stream whose partial text is typed as it grows.
const STREAM = Object.freeze({
  vadThreshold: 0.5, // VAD value that counts as speech (sherpa's VAD gives 1/0)
  endSilenceMs: 600, // silence that ends an utterance (commits its text)
  // Audio kept from before speech starts. A fresh Nemotron stream drops its
  // first word without enough lead-in (300 ms: 5/20 test clips matched a
  // single stream; 600 ms: 10/20; 1000 ms: 19/20, same as 1500 ms).
  prerollMs: 1000,
  minSpeechMs: 250, // utterances with less speech than this are dropped (clicks, coughs)
  maxUtteranceSec: 20, // past this, an utterance ends at the next pause
  hardMaxUtteranceSec: 30, // and with no pause, it's cut here regardless
});

module.exports = { MODELS, RECOGNIZER_NAME, SAMPLE_RATE, STREAM, RECOGNIZER, VAD };
