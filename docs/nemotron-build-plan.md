# Build plan: whisper.cpp → Nemotron 3.5 streaming ASR

Status: approved. Phase 0 done 2026-12-08: go, with the user's decisions
below (wake words removed, 560 ms int8, spoken-form numbers). Phase 1 done
2026-12-08 (results at the end). Phase 2 done 2026-12-09. Phase 3 next.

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
| Default chunk size | 560 ms (`att_context_size` right context 6) | Confirmed in Phase 0 (user accepted RTF ≈0.35 on the dev machine). |
| Export | Official k2-fsa int8, 560 ms | `csukuangfj2/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11`; files, sizes and hashes in Phase 0 results. |
| Numbers | Spoken form, as the model emits it | No inverse text normalization ("four thirty pm", not "4:30 pm"). Decided 2026-12-08. |
| Wake words | Removed | Wake only by hotkey (keyboard or mouse button). The sleep timer setting stays: after it runs out the app goes to standby (mic off, model kept loaded) and the hotkey wakes it. Decided 2026-12-08. |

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
`error`) so the typing side doesn't change. `wake-text` and the wake mode go
(see "Wake words removed" below).

Keep:
- VAD-bounded utterances, preroll, `minSpeechMs`, `endSilenceMs`.
- `generation` stale-job guard and the serialized queue.
- off / listen modes; committing in-progress text when leaving listen.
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

Remove: `kickInterim`, `stepMs`, `lastInferredLen`, `inferring`,
`promptText`, `promptChars`, `dropEcho`, `echoMaxSpeechMs`, `wakePrompt`,
`setWakeWords`, the wake mode and `wakeWindowSec`.

Wake words removed (decided after Phase 0; bare wake words at the start of
a fresh stream decode to nothing):
- `src/state.js`: `activated` becomes **standby**: mic off, model kept
  loaded. The sleep timer moves awake → standby; the hotkey moves standby →
  awake (instant, no reload). Otherwise the hotkey toggles as today: off →
  awake, awake → off (unloads the model). Drop `heardText` and the
  `findWakeWord` import.
- `src/speech/index.js`: standby stops the mic and keeps the engine; drop
  the `wake-text` handler and `setWakeWords` calls.
- Delete `src/wake.js`. `src/settings.js`: drop `wakeWords` (ignore it if an
  old settings file still has it). Keep `sleepTimerSeconds` (0 = never sleep).
- `src/renderer/*`: remove the wake-word list UI; keep the sleep timer field.
  `src/main.js`: the tray label for standby ("Asleep — press <hotkey> to wake"
  instead of "say a wake word").
- `config.js` `STREAM`: drop `wakeWindowSec`.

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
  partials dropped), off mid-utterance, leaving listen commits in-progress
  text.
- `test/state.test.js`: standby transitions (timer → standby, hotkey from
  standby → awake, off unloads); remove wake-word cases.
- `test/text.test.js` (new): `joinUtterance` cases, tag stripping.
- Worker protocol: unit-test the main-side client against a fake worker
  (a `MessagePort` pair), not the real model.
- `npm test` and `npm run lint` green.

### Phase 7 — Integration and cross-platform (≈0.5–1 day)

- Real use on Windows (dev machine): dictate into a few apps, hotkey
  wake/standby, sleep timer,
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

## Phase 0 results (2026-12-08)

**Verdict: go, with the user's decisions (2026-12-08).** As specified,
three criteria were missed (WER, RTF at the chosen chunk, bare wake words);
Q5 passed. The user then decided: (1) accept spoken-form numbers, which is
what the WER gap mostly is (excluding the two number clips Nemotron is on
par with whisper); (2) accept 560 ms int8 at RTF ≈0.35; (3) remove wake
words and wake by hotkey only. With those, the migration goes ahead from Phase 1
with the int8 560 ms export below. The plan's Decisions table and Phases 3,
6 and 7 are updated to match. The measurements and the original options are
kept below for reference.

Setup: dev machine Ryzen 7 1700 (8C/16T, Zen 1, AVX2, no VNNI), Windows 10,
`sherpa-onnx-node` 2.0.3 (bundled onnxruntime 1.28.2, CPU only), 4 threads,
recognizer warmed up, greedy search unless noted. Clips: 20 dictation clips
recorded through the app's own capture pipeline (C920, 16 kHz), 78 s and 220
reference words, kept in `D:\cbb-scratch\clips` (outside the repo). WER is
normalized: case- and punctuation-insensitive, with number words 0–90 equal
to digits (`scripts/wer.js`). Whisper is today's engine, large-v3-turbo q5_0
on the GPU via Vulkan, transcribing each whole clip with no prompt.

### Q1: Export

| Export | Kind | Encoder size | WER | WER excl. 06/07* | RTF @ clips |
|---|---|---|---|---|---|
| whisper (today) | – | 574 MB | **13.6%** | 12.8% | 0.10 (GPU) |
| `csukuangfj2/…-560ms-int8-2026-06-11` | ORT dynamic int8 (MatMulInteger/ConvInteger) | 658 MB | 24.1% | **12.2%** | 0.338 |
| same, fp32 (`…-560ms-2026-06-11`) | reference | 2.5 GB | 26.8% | 14.8% | 0.401 |
| own int4, MatMulNBits block 32, acc 4 | weight-only | 683 MB | 36.4% | 28.1% | 0.376 |

\*Clips 06 and 07 are dense with numbers (see "Numbers" below).

- The official k2-fsa int8 export is the only int8 that loads in sherpa's
  `OnlineRecognizer`. It **is** the integer-only kernel type the plan
  warned about, but on our clips it is no worse than fp32: 220 words is
  too few to separate them. There is no int4 sherpa export. Our own int4
  (onnxruntime `MatMulNBits`, recipe in `D:\cbb-scratch\quantize.py`) is
  much worse (+16 pt) and no faster on Zen 1, so it is rejected.
- Candidate if we go ahead: `csukuangfj2/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11`
  (public, rev `ab43d895f5985b1bbab8b6eac8607fcdc05343f3`; also in the k2-fsa
  GitHub `asr-models` release):

  | File | Bytes | SHA-256 |
  |---|---|---|
  | encoder.int8.onnx | 657601403 | 012e9321373af99021415e0b0eb3ec827b4be3153be6f30d9b448fe65e896e68 |
  | decoder.int8.onnx | 14978075 | 19f9c98fc6d0a2c33a65a43b36fdb2e914c26c0aa9764be3aebc502a1e982fb0 |
  | joiner.int8.onnx | 9504438 | 4101c7c679a0bc30483794b27a059e34e79232aa2068d78d51231a22c8b0d7ce |
  | tokens.txt | 131440 | 729cc103155bafa785f9cd45746cd41cabe97eab7182fc04d594129587958f8a |

  URL pattern: `https://huggingface.co/csukuangfj2/<repo>/resolve/main/<file>`.
  The 160 and 1120 ms int8 repos share the decoder, joiner and tokens; their
  encoders are `e1b39e5e…aebd4` (160 ms) and `2fff2166…f772` (1120 ms).
- Avoid the `apbaxel/…-int8` mirror: it has the same bytes, but its README's
  "license" text is wrong (it describes a 35B language model).

### Q2: Chunk size

| Chunk (int8) | WER | WER excl. 06/07 | RTF, greedy | RTF, hotword beam | First partial after onset |
|---|---|---|---|---|---|
| 160 ms | 25.5% | 17.3% | 0.90 | – | ≈0.5 s |
| 560 ms | 24.1% | 12.2% | 0.34–0.36 | 0.39–0.43 | ≈0.7 s |
| 1120 ms | 25.9% | 17.9% | 0.22–0.25 | 0.32 | ≈1.3 s |

RTF is wall-clock accept+decode time divided by audio time (38 s
synthetic clip and the 78 s clip set). Per-chunk cost is mostly fixed
overhead (~170 ms per 560 ms encoder call), so 8 threads don't help and fp32
is no faster. **No chunk meets the rule:** 560 ms is the most accurate but
RTF 0.34 > 0.3. 1120 ms passes RTF but is 5.7 pt worse (excl. numbers). 160
ms barely keeps up with live speech.

### Q3: Accuracy vs. whisper

- Overall: Nemotron int8 560 ms 24.1% vs whisper 13.6%, **≈10 pt worse →
  misses the ≤1 pt criterion.**
- Excluding the two number clips: 12.2% vs 12.8%, on par. Names,
  run-ons, tech words and questions are about equal. Each engine has its
  own slips (whisper "Send git", "Praia/Jochlin"; Nemotron "Pria/Joquen",
  "micro" for "microphone").
- **Numbers:** Nemotron emits spoken form, e.g. "one thousand two hundred
  forty nine dollars fifty cents", "four thirty pm", "March third twenty
  twenty seven". Whisper writes "$1,249.50", "4.30pm", "March 3rd, 2027".
  Those two clips alone are 29 of Nemotron's 53 errors. On 07 it also
  looped once: "five five five five five … oh one four two" (12× "five").
- Punctuation: commas and mid-sentence periods are good. The **final
  period/question mark is usually missing**, and the ending of the last
  word is sometimes clipped. Capitalization is good.
- The English-only `nemotron-speech-streaming-en-0.6b` reference was not
  run (the plan only calls for it if 3.5's English is clearly worse; on
  non-number clips it isn't).

### Q4: Wake words

- sherpa hotwords **do work** with this NeMo transducer
  (`modified_beam_search` + `hotwordsFile`). The file must be
  pre-tokenized, because the export has no `bpe.vocab`; the spike's
  `--wake` does this. Score 3 visibly biases output; 6 hallucinates.
  Hotwords are per recognizer: the Node API has no per-stream hotwords,
  so changing wake words means rebuilding the recognizer (~2.5 s). Beam
  search costs about +0.07 RTF.
- Hit rate on the 8 wake clips (false wakes on 12 non-wake clips: 0 for
  every row): whisper with the wake prompt 4/8; Nemotron greedy 4/8;
  hotwords score 2.5: 5/8.
- **Blocking problem:** a stream that *starts* with a bare wake word
  outputs nothing. "Bing bong.", "Cap.", "Bing bong ×3" all decode to ''
  in every config (int8/fp32, 560/1120 ms, greedy/beam/hotwords, lang
  en/auto, with 1 s lead-in silence). The same audio placed after "Okay,
  sounds good" in one stream *is* recognized ("bing", "cap"). The
  first-word drop also shows on longer clips with int8 ("Bing bong, are you
  listening" → "Bong, are you listening"). Per-utterance fresh streams (the
  Phase 3 design) would make bare wake words unreliable.

### Q5: Native module in utilityProcess: passes

- Decodes in an Electron 39 `utilityProcess` in dev (RTF 0.370) and in a
  packed build (electron-builder `--dir`, the same as `npm run pack`, via a
  scratch config with the spike as `main` and
  `asarUnpack: node_modules/sherpa-onnx-*/**`): RTF 0.359, load 2.6 s. The
  DLLs next to the addon load fine from `app.asar.unpacked`.
- Gotcha for Phase 1: Electron forbids external (off-heap) buffers. Call
  `readWave(f, false)` and pass `enableExternalBuffer=false` to `Vad.front()`.

### Decisions needed (any one changes the plan)

1. **Numbers.** Nemotron has no inverse text normalization. Options:
   (a) accept spoken-form numbers; (b) add English ITN, either our own
   rules in JS (risky) or sherpa `ruleFsts` with an English ITN FST built
   from NeMo's grammars (extra build work); (c) don't migrate.
2. **Speed vs. chunk.** On this CPU 560 ms runs at RTF ≈0.35, which is real
   time with ~3× headroom but over the 0.3 bar. Either accept 560 ms at
   ~0.35, take 1120 ms (+5.7 pt WER, ~0.6 s more latency), or treat the dev
   machine as below target spec.
3. **Wake words.** Either keep one long-lived stream in wake mode (so wake
   words get context; needs a spike), add sherpa's separate
   `KeywordSpotter` with a small English KWS model (a new model and
   download), or require a lead-in phrase. Plain hotwords alone don't fix
   bare "bing bong"/"cap".

Spike tooling (kept): `scripts/nemotron-spike.js` (`--wake`, `--lead`,
`--clips`, `--quant`, `--beam`), `scripts/wer.js`,
`scripts/whisper-clips.js`, `scripts/record-clips.js`. Raw outputs are in
`D:\cbb-scratch\results`.

## Phase 1 results (2026-12-08)

Built `src/speech/worker.js` (utilityProcess; protocol as in Phase 1 above)
and `src/speech/worker-client.js` (main side: forks the worker, promises for
`init` / `vadPush` / `end` / `release`, `partial` / `error` / `exit` events,
crash → pending calls reject + `error`, next `init()` forks a fresh worker).
Unit tests: `test/worker-client.test.js` (client against a fake worker over a
MessagePort pair) and `test/worker.test.js` (the worker's handler against a
fake sherpa). Smoke test: `scripts/worker-smoke.js`.

Protocol details fixed while building it:

- Requests that get a reply (`init`, `audio`, `end`, `release`) carry a
  `seq`; replies and request errors echo it. Errors with no `seq` are
  reported as the client's `error` event.
- `reset` resets the VAD only (state + partial hop). `final` also carries
  `stats { audioMs, busyMs, drainMs, rtf }`. `release` replies `released`
  and the process exits; the client waits for the exit (kills after 3 s).
- sherpa's `Vad` exposes no probabilities, so `vad.probs` is
  `isDetected()` as 1/0 per 512-sample hop. Silero defaults in the worker:
  threshold 0.5, minSilence 0.1 s, minSpeech 0.1 s, maxSpeech 600 s
  (overridable via `init.vad`; Phase 2 moves them to `config.js`).
  Finished segments are popped and discarded, so the worker never calls
  `Vad.front()`.
- Electron's `utilityProcess.postMessage` only transfers MessagePorts, so
  audio is structured-cloned to the worker (~64 KB/s). The client sends its
  own compact copy, so caller buffers (e.g. the preroll ring) are never
  detached; over a MessagePort transport the copy is transferred.
- End of utterance feeds 1.2 s of silence before `inputFinished()` (as the
  spike did); drain ≈0.4 s on the dev machine. Shorter tails drop final
  words: 0.8 s → 17/20 clips match, 0.6 s → 15/20 ("design te", "Captain" →
  ""). Revisit in Phase 7.

Smoke test (int8 560 ms, 4 threads, greedy, 20 clips / 78 s, 20 ms feeds,
VAD on the same audio):

| Run | Load + warm-up | Overall RTF | Drain (median) | Text vs `n-int8-560.json` |
|---|---|---|---|---|
| Electron 39 dev | 4.2 s + 0.6 s | 0.331 | 395 ms | 20/20 identical |
| Packed (`--dir`, worker inside `app.asar`, `asarUnpack node_modules/sherpa-onnx-*/**`) | 3.5 s + 0.6 s | 0.344 | 409 ms | 20/20 identical |

Killing the worker process mid-session rejected pending calls, raised one
`error` (exit code 1), and the next `init()` forked a new worker and loaded
the models again. Logs: `D:\cbb-scratch\results\worker-smoke-*.log`;
scratch pack config: `D:\cbb-scratch\pack-worker.json`.

Silero VAD for Phase 5 (sherpa's export; downloaded to
`D:\cbb-scratch\models\silero-vad\`):

| File | URL | Bytes | SHA-256 |
|---|---|---|---|
| `silero_vad.onnx` | https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx | 643,854 | `9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6` |

## Phase 2 results (2026-12-09)

`src/speech/engine.js` is now the main-process wrapper over `WorkerClient`
with the interface above (`hopSamples`, `vadPush`, `vadReset`, `begin`,
`feed`, `end`, `cancel`, `partial` event, `variant: 'cpu'`, `release`), plus:

- `createEngine({ modelPaths })` takes `{ encoder, decoder, joiner, tokens,
  vad }`; if init fails it releases the worker before rethrowing.
- `engine.on('error')` forwards worker crashes and errors with no owning
  call; `engine.ready` turns false once the worker has died. Wiring that into
  `index.js` (status `error`, drop the engine, reload on next activation)
  is left to Phase 3, which rewrites the engine's call sites anyway.
- `end()` resolves to the raw text (Phase 4 adds tag stripping and
  `joinUtterance`); the worker's per-utterance stats are logged at debug.
- `vadReset()` returns a Promise, since the streamer calls `.catch()` on it.
- `config.js` gains `RECOGNIZER` (`chunkMs`, `numThreads` with 0 = worker
  default, `tailSec`) and `VAD` (Silero's threshold, min silence/speech, max
  speech). The worker reads its defaults from them; `STREAM.endSilenceMs`
  still ends utterances.
- Whisper's variant fallback and `audioCtxFor` are gone.

The app does not run end to end between Phases 2 and 5: `index.js` still
passes Whisper paths, the streamer still calls `transcribe`, and `MODELS`
still lists Whisper. `scripts/whisper-clips.js` (Phase 0 tooling) used the
old `createEngine().transcribe` and no longer works.

Tests: `test/engine.test.js` (engine against a fake client); `npm test`
55/55 and `npm run lint` pass. The Phase 1 smoke test, rerun after the worker
moved to `config.js` defaults (Electron 39 dev, int8 560 ms): 20/20 clips
match the reference, RTF 0.365, drain median 430 ms, and kill → re-init works.
