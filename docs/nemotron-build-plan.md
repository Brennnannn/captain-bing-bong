# Build plan: whisper.cpp → Nemotron 3.5 streaming ASR

Status: approved, not started. Written 2026-12-08.

## Goal

Replace whisper.cpp (`@fugood/whisper.node`, large-v3-turbo) with NVIDIA
**Nemotron 3.5 ASR Streaming 0.6B**, locked to English, running through
**sherpa-onnx** — and use it as a true streaming recognizer, not as a
drop-in "transcribe this buffer" replacement.

Why: Nemotron is cache-aware streaming (each 80 ms frame is encoded once,
partials grow incrementally), emits punctuation + capitalization, and its
RNN-T decoder doesn't hallucinate/loop like Whisper. Most of the Whisper
workarounds in `streamer.js`, `engine.js` and `text.js` go away, latency
drops, and CPU-only inference is fast enough (community reports 3–6×
realtime on CPU), so we stop depending on Vulkan/Metal.

## Decisions already made

| Decision | Choice | Notes |
|---|---|---|
| Model | `nvidia/nemotron-3.5-asr-streaming-0.6b` | Multilingual model; English forced per stream. Chosen over the English-only `nemotron-speech-streaming-en-0.6b` for its license. |
| Language | Locked to English | `stream.setOption('language', 'en')` on every stream. Never leave it unset — unset = auto-detect, which also appends a `<en-US>`-style tag to the text. |
| License | OpenMDW-1.1 | Commercial use and redistribution OK. Must ship the license text and NVIDIA's copyright/origin notices with the app. Grants terminate if we sue alleging the model infringes IP. |
| Runtime | `sherpa-onnx-node` (v2.0.3+) | Prebuilt for win-x64/ia32/arm64, darwin-x64/arm64, linux-x64/arm64. Streaming API: `OnlineRecognizer` / `OnlineStream`. Also provides Silero VAD (`Vad`). |
| Process model | Inference in an Electron `utilityProcess` | sherpa-onnx's `decode()` is **synchronous**; in the main process it would freeze the tray and typing pipeline. |
| Whisper | Removed entirely | No fallback engine. `@fugood/whisper.node` and its build excludes go. |
| Default chunk size | 560 ms (`att_context_size` right context 6) | Provisional — Phase 0 confirms or changes it (see criteria there). |

## Open questions Phase 0 must answer

These are measured, not decided up front. Phase 0 reports the numbers and a
recommendation; anything that changes the plan goes back to the user.

1. **Which quantized ONNX export.** We want a quantized model; fp32 is the
   accuracy reference only. Candidates on Hugging Face (verify public + file
   list + sizes): `csukuangfj2/*nemotron-3.5-asr-streaming-0.6b*` int8
   variants (some are per-chunk-size exports), other community exports
   (e.g. `codavidgarcia/nemotron-3.5-asr-streaming-onnx`), or our own export
   with sherpa-onnx's NeMo export script + onnxruntime quantization. It must
   load in sherpa-onnx's `OnlineRecognizer` — Microsoft's Foundry Local /
   ORT-GenAI builds and the GGUF on the model card (NeMo-Speech.cpp) are
   different runtimes and don't count. Record exact repo/URL, files, sizes
   and SHA-256s.

   What to expect, from Microsoft's study of the English sibling model
   (arXiv 2604.14493, 0.56 s chunk, ONNX on CPU): int8 k-quant ≈ lossless vs
   fp32 ONNX (1.28 GB); int4 k-quant +0.2 WER (0.67 GB, their recommended
   pick); int4 round-to-nearest +0.4; **integer-only kernels
   (ConvInteger/MatMulInteger) +2.1 WER — avoid.** Test int8 and, if an
   int4 export is available or easy to produce, int4; pick int4 if its WER
   is within ~0.3 pt of int8 on our clips.
2. **Chunk size.** Compare 160 / 560 / 1120 ms on the same recordings.
   Pick the smallest chunk whose WER is within ~0.5 pt of 1120 ms and whose
   CPU real-time factor is < 0.3 on the dev machine. Each chunk size is
   typically a separate export.
3. **Accuracy vs. today.** Same set of 10–20 real dictation clips (record
   them; include short commands, long run-ons, numbers, names, wake words)
   through current whisper and through Nemotron. Report WER (normalized,
   case/punct-insensitive) and an eyeball of punctuation quality. If 3.5's
   English is clearly worse than expected, also run the English-only
   `nemotron-speech-streaming-en-0.6b` (sherpa export
   `csukuangfj/sherpa-onnx-nemotron-speech-streaming-en-0.6b-int8-2026-01-14`)
   as a reference and report back. Switching to it means a license change
   (NVIDIA Open Model License), which is the user's call.
4. **Wake words.** Whisper got the wake words as a prompt bias. Check
   whether sherpa-onnx hotwords (`hotwordsFile`, `modified_beam_search`)
   work with this NeMo transducer. If not, measure wake-word hit rate
   without biasing on recordings of the configured wake words. If it's
   poor, stop and raise it with the user before Phase 3.
5. **Native module in `utilityProcess`.** Confirm `sherpa-onnx-node` loads
   and decodes inside a `utilityProcess` in dev *and* in a packed build
   (`npm run pack`), with the addon unpacked from asar.

**Go/no-go:** proceed if Nemotron's WER is no worse than whisper's by more
than ~1 pt on our clips, RTF < 0.3 at the chosen chunk, and Q5 works. Any
miss → report to the user, don't push on.

## Prerequisite

The working tree has uncommitted changes in `src/speech/*`, `src/typing/*`
and two tests. Get them committed (ask the user) before touching
`engine.js`, `streamer.js` or `text.js`. Do the migration on a branch.

## Phases

### Phase 0 — Spike (≈1 day) — gate

- `scripts/nemotron-spike.js` (keep it; it's useful later for re-tuning):
  loads models from a given dir, streams a WAV in 20 ms chunks through
  `OnlineRecognizer`, prints partials with timestamps, final text, RTF and
  time-to-first-partial. Flags: `--chunk`, `--int8`, `--wav`, `--hotwords`.
- A tiny WER helper for the clip comparison (whisper side can reuse the
  current `createEngine().transcribe`).
- Run inside Electron (`electron scripts/nemotron-spike.js`) so ABI matches.
- Output: a short results section appended to this doc (numbers + chosen
  export + chunk + answers to Q1–Q5).

### Phase 1 — Inference worker (≈1 day)

- `src/speech/worker.js`, started with `utilityProcess.fork`. Owns the
  `OnlineRecognizer`, one `OnlineStream` per utterance, and the `Vad`.
- Message protocol (main ↔ worker), all JSON except audio (transfer
  `Float32Array` buffers):
  - → `init { modelPaths, chunk, numThreads }` ← `ready` | `error`
  - → `audio { samples }` ← `vad { probs: number[] }` (one per 512-sample hop)
  - → `begin { id, preroll }` (open stream, feed preroll)
  - → `feed { id, samples }` ← `partial { id, text }` (only when text changed)
  - → `end { id }` (`inputFinished`, drain decode) ← `final { id, text }`
  - → `cancel { id }`, `reset`, `release`
- Decode loop: after each feed, `while (isReady) decode`; read `getResult`.
- Threads: `numThreads` = min(4, cores/2) to start; tune in Phase 7.
- Main side handles worker crash → status `error` + restart on next
  activation.

### Phase 2 — Engine (≈1 day)

Rewrite `src/speech/engine.js` as the main-process client of the worker.
New interface the streamer relies on (replaces `transcribe`):

```js
engine.hopSamples            // 512
engine.vadPush(chunk)        // -> Promise<number[]>   per-hop speech probs
engine.vadReset()
engine.begin(id, preroll)    // open an utterance stream
engine.feed(id, chunk)
engine.end(id)               // -> Promise<string>  final text
engine.cancel(id)
engine.on('partial', ({ id, text }) => …)
engine.variant               // 'cpu' (kept so index.js status code is unchanged)
engine.release()
```

- VAD: sherpa's `Vad` reports detected/not rather than per-hop
  probabilities. Feed it in 512-sample windows and emit `isDetected()` as
  1/0 per hop so the streamer's hop math, `vadThreshold` and the
  long-utterance split keep working. (If Silero via sherpa exposes probs,
  use those instead.) Put Silero's own threshold/min-silence config in
  `config.js`; keep `endSilenceMs` in the streamer as the source of truth.
- Delete the Vulkan/default variant fallback and `audioCtxFor`.

### Phase 3 — Streamer (≈1.5 days) — the core

`src/speech/streamer.js` keeps its external contract (`setMode`,
`newSegment`, `pushAudio`, `flushed`, `idle`, events `edit` / `speech` /
`wake-text` / `error`) so `index.js` and the typing side don't change.

Keep:
- VAD-bounded utterances, preroll, `minSpeechMs`, `endSilenceMs`.
- `generation` stale-job guard and the serialized queue.
- off / wake / listen modes; committing in-progress text when leaving
  listen.
- `emitText` + `diffTranscript` typing (partials are mostly append-only now,
  so edits get small).

Change:
- Utterance start → `engine.begin(id, preroll)`; each chunk while in an
  utterance → `engine.feed`; partial events → `emitText(text, false)` if
  still current and in listen mode.
- Finalize → `engine.end(id)` → `emitText(text, true)` and update
  `committed`.
- `minSpeechMs` not met at end → `engine.cancel(id)`, emit nothing.
- `maxUtteranceSec`: keep a cap (raise to ~30 s) and still cut at the
  quietest recent hop, but implement it as end the current stream at the cut
  and begin a new one with the remainder. Simpler than today's
  re-slice-and-retranscribe.
- Wake mode: stream the utterance's first `wakeWindowSec`; emit
  `wake-text` from **partials** as well as the final, so waking can happen
  mid-phrase (`controller.heardText` already tolerates repeats? verify in
  `src/state.js`; dedupe in the streamer if not).

Remove: `kickInterim`, `stepMs`, `lastInferredLen`, `inferring`,
`promptText`, `promptChars`, `dropEcho`, `echoMaxSpeechMs`, `wakePrompt`
prompt plumbing (keep `setWakeWords` — it feeds hotwords if Q4 says they
work, else is a no-op).

### Phase 4 — Text (≈0.5 day)

- `src/speech/text.js`: drop `ANNOTATION`, `trimRepeats`,
  `stripEllipses` (Whisper-only failure modes). Keep `norm`.
- Add `joinUtterance(committed, text)`: each utterance is a fresh stream,
  so the model capitalizes its first word and may end it with a period even
  mid-sentence. Rule of thumb: if `committed` doesn't end in `.?!` and the
  new text's first word isn't `I`/`I'm`/etc. or an all-caps/proper-looking
  token, lowercase its first letter. Keep it conservative; test it.
- Strip any `<xx-XX>` language tag defensively.

### Phase 5 — Models, config, packaging, license (≈1 day)

- `config.js` `MODELS`: replace `whisper` with the Phase 0 export's files
  (`encoder`, `decoder`, `joiner`, `tokens`) and replace the ggml Silero
  with sherpa's `silero_vad.onnx`. Exact URLs, sizes, SHA-256s.
- `index.js`: download progress currently keys on `whisper`; key on the
  encoder (the big file) instead. Loading status name → model name.
- No migration code: the app has a single user, so the old Whisper files
  are deleted by hand once (see the end of Phase 7).
- `package.json`: add `sherpa-onnx-node`; remove `@fugood/whisper.node` and
  the three `!node_modules/@fugood/...` file excludes; `asarUnpack`
  `node_modules/sherpa-onnx-*/**` instead of `@fugood/node-whisper-*`.
  Check `postinstall` (`install-app-deps`) is happy with the prebuilt addon
  (it's N-API; no rebuild expected).
- License: add `THIRD_PARTY_NOTICES.md` (or `licenses/`) with the
  OpenMDW-1.1 text and NVIDIA's notices, include it in the build `files`,
  and link it from wherever the app shows about/credits. Also sherpa-onnx
  (Apache-2.0) notices.
- Update the mic usage string / README if they mention Whisper.

### Phase 6 — Tests (≈1 day)

- `test/streamer.test.js`: rewrite the fake engine to the new interface.
  Fake partials = one word per 0.5 s of loud audio fed so far, emitted on
  feed; final = same on `end`. Cover: partial typing, finalize commit,
  short-noise cancel, long-utterance cut, `newSegment` mid-utterance (stale
  partials dropped), off mid-utterance, wake mode from partials, leaving
  listen commits in-progress text.
- `test/text.test.js` (new): `joinUtterance` cases, tag stripping.
- Worker protocol: unit-test the main-side client against a fake worker
  (a `MessagePort` pair), not the real model.
- `npm test` and `npm run lint` green.

### Phase 7 — Integration and cross-platform (≈0.5–1 day)

- Real use on Windows (dev machine): dictate into a few apps, wake/sleep,
  focus switches, mic switch, turn off mid-utterance.
- Tune `numThreads`, chunk, `endSilenceMs` (likely shorter now).
- `npm run pack` / `npm run dist`: installer size, first-run download, model
  load time. macOS arm64 and Linux via `npm run sandbox-test` where it
  applies.
- Append final numbers to this doc.
- One-time manual cleanup on the dev machine, only after Nemotron is
  confirmed working (whisper is the fallback until then): delete
  `ggml-large-v3-turbo-q5_0.bin` and `ggml-silero-v6.2.0.bin` from the
  app's models folder (`<userData>/models`, likely
  `%APPDATA%\Captain Bing Bong\models`; check the path first). Ask the user
  before deleting. Not shipped as code.

## Estimate

≈5–7 working days total; Phase 0 is the go/no-go gate.

## References

- Model card: https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b
- License: https://openmdw.ai/license/1-1/
- sherpa-onnx: https://github.com/k2-fsa/sherpa-onnx (Node API in
  `sherpa-onnx-node`: `streaming-asr.js`, `vad.js`, `types.js`)
- Community ONNX export + CPU numbers:
  https://github.com/codavidgarcia/nemotron-3.5-asr-streaming-onnx
