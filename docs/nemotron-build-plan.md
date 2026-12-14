# Build plan: whisper.cpp → Nemotron 3.5 streaming ASR

Status: approved. Phase 0 done 2026-12-08: go, with the user's decisions
below (wake words removed, 560 ms int8, spoken-form numbers). Phase 1 done
2026-12-08 (results at the end). Phase 2 done 2026-12-09. Phase 3 done 2026-12-09 with the
recommended answers to Q1–Q3 (results at the end). Phase 4 done 2026-12-09
(scope changed: pass-through text plus hunk edits; see results). Phase 5 done
2026-12-09; standby folded into Off the same day (see Phase 5 results). Phase 6 done 2026-12-09 (test gaps), plus the
getItOut Windows typing port pulled into Phase 7. Phase 7 integration next.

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

**Windows only** (decided 2026-12-09, after Phase 6): macOS and Linux have
built-in dictation, so the nut.js and xdotool/wtype typing backends, macOS
tray templates and microphone prompt, Linux tray handling and the mac/linux
build targets were removed. Mentions of macOS, Linux, nut.js or other
platforms below are history.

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

### Phase 3 — Streamer, standby, wiring (≈1.5–2 days) — the core

Detailed plan written 2026-12-09 after Phase 2. Decisions marked **(Q)** went
back to the user, who accepted the recommended answer for all three
(2026-12-09). Built as planned, except `prerollMs` (see Phase 3 results).

#### Goal

The streamer drives one Nemotron stream per utterance through the Phase 2
engine and types its partials live. Wake words go and are replaced by a
hotkey-woken standby. `index.js` loads the new engine and the app runs end
to end again on the branch. Its external contract stays the same (`setMode`,
`newSegment`, `pushAudio`, `flushed`, `idle`; events `edit` / `speech` /
`error`), so `src/typing/*` doesn't change.

#### 3.1 `src/speech/streamer.js`

Modes: `off`, `listen`, and a new **`standby`**. `wake` is removed.
`standby` is needed because the mic stops in standby: an utterance in
progress would otherwise never see its ending silence. Its rules:
- Entering it commits any utterance in progress, as leaving `listen` does
  today.
- While in it, audio is ignored.
- `committed` (spacing context) is kept, because after a wake you are
  usually still in the same field.
- It resets the VAD and the preroll, since there will be a gap in the audio.

**Utterance lifecycle** (ids are still `nextId++`; `generation` still guards
stale jobs):

| Event | Today | New |
|---|---|---|
| Speech starts | `startUtterance` copies preroll into a `GrowableAudio` | `engine.begin(id, concat(preroll))`. The preroll already holds the current chunk. |
| Chunk while in an utterance | `utt.audio.push` + `kickInterim` | `engine.feed(id, chunk)`; count `utt.samples += chunk.length` |
| Partial arrives | – | `engine.on('partial')`: if `id === utt.id`, id > `finalizedThrough`, mode is `listen` and `utt.speechHops` meets `minSpeechMs` → enqueue (generation-gated) `emitText(text, false)` |
| `endSilenceMs` of silence | `finalize(end)` re-transcribes the sliced audio | `finalize()`: call `engine.end(id)` **now** (the worker starts draining at once), then enqueue a job that awaits it and does `emitText(text, true)` + `committed` |
| Speech below `minSpeechMs` at end | transcribe nothing, `emitText('', true)` | `engine.cancel(id)`; still enqueue `emitText('', true)`, so any interim text is removed (partials are gated, so normally there is none) |
| Too long | `splitLongUtterance` re-slices at the quietest hop | see 3.2 |
| `newSegment()` mid-utterance | drop `utt` | `engine.cancel(utt.id)`, then as today |
| `setMode('off')` | finalize (whose job is then dropped by the generation bump) | `engine.cancel(utt.id)`, bump generation, reset, `vadReset` |

Notes:
- Routing partials through `enqueue` keeps them in order behind a pending
  final. A partial for utterance N+1 can't be typed before N's final text
  has been emitted and `typed` reset. The worker is FIFO, so partials for N
  always arrive before N's `final`.
- The `engine.end()` promise from `finalize` gets a `.catch` straight away.
  If its queue job is skipped (newer generation) or the worker dies, the
  rejection must not go unhandled.
- No audio buffer is kept per utterance: `GrowableAudio`, `endSample` and the
  `+150 ms` tail all go. The stream has already received the ending silence;
  the worker then adds `RECOGNIZER.tailSec`. Phase 7 should try lowering
  `tailSec`, since about 600 ms of real silence is now fed before it.
- Remove: `kickInterim`, `inferring`, `lastInferredLen`, `promptText`,
  `dropEcho`, `lastUtterance`, `setWakeWords` / `wakePrompt`, the `wake`
  branch of `finalize`, and the `wake-text` event. The `norm` import goes.
- Keep: preroll ring, `minSpeechMs`, `endSilenceMs`, the `speech` event (it
  drives the sleep timer), `emitText` + `diffTranscript`, `newSegment`'s
  isFinal confirm, the `queue` / `ingest` serialization, `flushed` and
  `idle`.
- `idle()` must also wait for outstanding `end()` promises, so that
  `index.js` can release the engine safely after `idle()`. This holds
  because the finalize job, which awaits `end()`, is on the queue.

#### 3.2 Long utterances **(Q1)**

The original plan ("end the stream at the quietest recent hop and begin a
new one with the remainder") can't work as written. By the time we cut, the
audio after the cut has already been fed to the old stream. Ending that
stream would decode the remainder too, and starting a new stream with it
would type those words twice.

Recommended instead:
- **Soft cap** `maxUtteranceSec` = 20 s: after it, end the stream at the first
  chunk whose VAD hops include a silent one (sherpa's VAD reports silence
  only after ≥100 ms of it), and begin the next stream with the following
  chunk.
- **Hard cap** `hardMaxUtteranceSec` = 30 s: if there was no pause by then,
  cut at the current chunk boundary, accepting that a word may be split.

Each piece is committed like a normal utterance. The `probs` bookkeeping per
utterance and the quietest-hop search go away. (Alternative: drop the cap,
since Nemotron streams don't degrade with length. The cost is that text is
only committed at real pauses, and a 5-minute monologue is one stream.)

#### 3.3 `src/speech/config.js` `STREAM`

- Keep `vadThreshold`, `endSilenceMs`, `prerollMs` and `minSpeechMs`.
- `maxUtteranceSec`: 12 → 20, plus `hardMaxUtteranceSec: 30`.
- Remove `language`, `stepMs`, `wakeWindowSec`, `promptChars` and
  `echoMaxSpeechMs`.
- Rewrite the comment block, which still describes whisper.cpp's stream mode.

#### 3.4 `src/state.js`: standby

- `STATES = { OFF: 'off', STANDBY: 'standby', AWAKE: 'awake' }`. `ACTIVATED`
  goes.
- Transitions:
  - off → awake: `activate` / `toggle`.
  - awake → off: `toggle` / `deactivate`.
  - awake → standby: sleep timer.
  - standby → awake: `toggle` (the hotkey) or a new `wake()`.
  - standby → off: `deactivate`.

  `toggle()` therefore becomes: off → awake, standby → awake, awake → off.
- Remove `heardText` and the `findWakeWord` import, and update the header
  diagram.
- Delete `src/wake.js`.

#### 3.5 `src/speech/index.js`

- `apply()` by state:
  - **off**: as today. `streamer.setMode('off')` now cancels rather than
    finalizes.
  - **standby**:
    - `mic.stop()`.
    - `streamer.setMode('standby')`, which commits any in-progress
      utterance; its final is still typed.
    - Keep the engine and the typing session (focus tracking keeps spacing
      right).
    - If the engine isn't loaded (cannot normally happen), load nothing.
  - **awake**: load if needed, start the typing session,
    `setMode('listen')`, `mic.start()`.
- Remove the `setWakeWords` calls, the `wake-text` handler and the
  `wakeWords` part of `settingsChanged()`.
- `load()` builds `modelPaths` from the downloaded files and calls
  `createEngine({ modelPaths })`; the loading status uses the recognizer's
  name. See **(Q3)** for the MODELS swap.
- Worker crash **(Q2)**, recommended:
  - `engine.on('error')` with `!engine.ready` → log it, set status `error`
    ("Speech engine stopped unexpectedly — press <hotkey> to restart"), and
    call `controller.deactivate()`.
  - `apply(OFF)` then stops the mic and typing and releases the dead engine.
    `release()` on a dead client is a no-op. The status stays `error`
    (existing rule).
  - One hotkey press reloads. No automatic restart loop.
- Engine errors while the worker is alive (a bad request) are only logged.
- Header comment: replace "VAD + Whisper" and the activated description.

#### 3.6 Settings, renderer, tray

- `src/settings.js`:
  - Drop `wakeWords` from `DEFAULTS`, `sanitize` and `get()`. An old
    settings file that still has it is ignored, and the key disappears on
    the next save.
  - Sleep timer comment: "before going to standby".
- `src/renderer/index.html` / `renderer.js` / `styles.css`:
  - Remove the wake-word field, `renderWakeWords` and the `.chips` styles
    (only the wake list uses them).
  - Sleep timer hint: "After this long without speech it goes to standby;
    press the hotkey to wake. 0 = never sleep."
  - `[data-state="activated"]` → `standby`.
- `src/main.js`:
  - `STATE_LABELS[STANDBY]` = `Asleep — press ${hotkeyLabel()} to wake`
    (computed, since the hotkey can change).
  - Tray menu in standby: "Wake up" (`controller.wake()`) and "Turn off"
    (`deactivate`).
  - Otherwise the menu stays as today: Activate / Deactivate.
  - `app:toggle` IPC (the popover button) behaves like the hotkey.
- Tray icons: rename `assets/tray-activated*.png` → `tray-standby*.png`
  (4 files, `git mv`), and the `activated` key in `scripts/build-icons.py`
  (plus its comment) to `standby`.

#### 3.7 Models: pulled forward from Phase 5 **(Q3)**

`index.js` still downloads and passes Whisper. The recommendation is to move
Phase 5's `MODELS` swap into Phase 3, so the branch runs end to end and
Phase 3 can be tried in the real app:
- `MODELS`: `encoder`, `decoder`, `joiner` and `tokens` from the Phase 0
  table, plus `vad` = `silero_vad.onnx` from the Phase 1 table (URLs, sizes,
  SHA-256s already recorded).
- Store them in a subfolder (`models/nemotron-560ms-int8/…`), so
  `encoder.int8.onnx` has an obvious owner. Check that `models.js` creates
  subfolders; add `mkdirSync(dirname)` if it doesn't.
- `index.js`: download progress keys on `encoder` instead of `whisper`,
  summing the four files for the total. The loading status name becomes
  `Nemotron 3.5 ASR (int8, 560 ms)`.

Phase 5 keeps packaging (`package.json` deps and excludes, `asarUnpack`),
licenses and README. Until then `@fugood/whisper.node` stays installed but
unused.

#### 3.8 Tests (pulled forward from Phase 6, so `npm test` stays green)

- `test/streamer.test.js`: rewrite the fake engine to the new interface.
  - The fake VAD is as today (1/0).
  - Partials are one word per 0.5 s of loud audio fed so far, emitted
    asynchronously on `feed`.
  - `end` resolves to the same text, optionally after a delay.
  - The fake records `begin` / `feed` / `end` / `cancel`.

  Cases:
  - Partials typed live, then committed on silence.
  - The second utterance gets a leading space.
  - A short noise is cancelled and nothing is typed.
  - A partial before `minSpeechMs` is not typed.
  - Partials for a finalized or stale id are dropped.
  - A slow `end`: the next utterance's partials wait for the final.
  - Long-utterance soft cut at a pause, and hard cut at 30 s.
  - `newSegment` mid-utterance cancels and confirms.
  - `off` mid-utterance cancels.
  - `standby` commits in progress, ignores audio and keeps spacing; a focus
    change resets it.
  - An `end()` rejection (worker died) emits `error` and doesn't wedge the
    queue.

  The `transcript cleanup` test stays until Phase 4 changes `text.js`.
- `test/state.test.js`:
  - Timer → standby.
  - Speech pushes the timer back.
  - The hotkey wakes from standby.
  - `deactivate` from standby → off.
  - Sleep timer 0 never sleeps.
  - Settings sanitize drops `wakeWords`.
  - Remove the wake-word cases.
- `test/models.test.js`: adjust if it references `MODELS.whisper` or flat
  paths.
- `npm test` and `npm run lint` green.

#### 3.9 Verify

- `npm test` and `npm run lint`.
- `npm start` on the dev machine. Models download into the new subfolder,
  then:
  - Dictate into Notepad: partials appear while speaking and are committed
    after a pause.
  - The sleep timer (set to 15 s) goes to standby: the mic indicator goes off
    and the tray shows "Asleep — press …".
  - The hotkey wakes instantly with no reload.
  - Switching focus mid-utterance.
  - Turning off mid-utterance.
  - Killing the `cbb-speech` process gives the error status and Off; one
    hotkey press reloads.
- Note first-partial latency and the lag between end of speech and commit
  for Phase 7.

#### Out of scope (later phases)

- Phase 4:
  - `joinUtterance`: each stream capitalizes its first word, and may end
    with a period even mid-sentence, until then.
  - Language-tag stripping.
  - Removing `cleanTranscript` / `trimRepeats`.
- Phase 5: packaging, licenses, README, removing `@fugood/whisper.node`.
- Phase 7: tuning `endSilenceMs`, `tailSec` and threads.

#### Open questions for the user

- **Q1 Long utterances:** soft cap 20 s at the next pause + hard cap 30 s
  (recommended), or no cap at all?
- **Q2 Worker crash:** go Off with an error, one hotkey press restarts
  (recommended), or restart automatically once?
- **Q3 Models:** move the `MODELS` swap from Phase 5 into Phase 3 so the app
  runs end to end now (recommended), or keep it in Phase 5?

### Phase 4 — Text and edits (≈0.5 day)

Revised with the user on 2026-12-09:

- Text goes through **exactly as the model sends it**. No lowercasing join
  and no added periods; punctuation gets tuned later. Language tags appear
  only when the language is left unset, and we always set it, so nothing
  strips them.
- `src/speech/text.js` deleted (the Whisper cleanup: `ANNOTATION`,
  `trimRepeats`, `stripEllipses`, `cleanTranscript`; `norm` had no other users).
- **Hunk edits** (ported from getitout `diff-hunks.ts`, branch
  `wip/pairing-and-arrow-diff`) replace the prefix/suffix diff, so only the
  changed runs are retyped. See Phase 4 results.
- Greedy repeat loop: investigate first, then decide the fix (see Phase 4 results).

### Phase 5 — Models, config, packaging, license (≈1 day)

- (Moves to Phase 3 if Q3 is accepted; see 3.7.) `config.js` `MODELS`: replace `whisper` with the Phase 0 export's files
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

- The streamer and state test rewrites move into Phase 3 (3.8); here,
  only top up gaps. `test/streamer.test.js`: rewrite the fake engine to the new interface.
  Fake partials = one word per 0.5 s of loud audio fed so far, emitted on
  feed; final = same on `end`. Cover: partial typing, finalize commit,
  short-noise cancel, long-utterance cut, `newSegment` mid-utterance (stale
  partials dropped), off mid-utterance, leaving listen commits in-progress
  text.
- `test/state.test.js`: standby transitions (timer → standby, hotkey from
  standby → awake, off unloads); remove wake-word cases.
- ~~`test/text.test.js`~~: dropped; Phase 4 removed all text processing.
- Worker protocol: unit-test the main-side client against a fake worker
  (a `MessagePort` pair), not the real model.
- `npm test` and `npm run lint` green.

### Phase 7 — Integration and cross-platform (≈0.5–1 day)

- Done early: Windows typing ported from getItOut (batched real keys with
  a unicode fallback; see "Phase 7 typing port" at the end). Still needs a
  real try in Notepad and a browser field.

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

## Phase 3 results (2026-12-09)

Built as planned in 3.1–3.8, with Q1–Q3 answered as recommended: a soft cap
of 20 s that ends at the next pause, a hard cap of 30 s; a worker crash sets
an error status and turns the app Off; the `MODELS` swap pulled forward from
Phase 5. Details that differ from the plan or that it left open:

- **`prerollMs` 300 → 1000.** A fresh Nemotron stream drops or garbles its
  first word without enough lead-in ("Send it" → "", "So I was" → "I was",
  "Call me" → "Pro me"). This is the Phase 0 first-word drop again, made
  worse because sherpa's VAD reports speech about 0.1 s late. On the 20
  clips, compared with one stream per whole clip: 300 ms gave 5/20
  identical, 600 ms 10/20, 1000 ms 19/20 and 1500 ms 19/20. Preroll only
  holds audio from after the previous utterance ended, so it can't repeat
  words.
- Partials are held back until the utterance has `minSpeechMs` of speech,
  then sent. If an `end()` fails (the worker died), the last partial is kept
  as the committed text and the queue carries on.
- After `newSegment()`, the VAD's leftover hop can open a tiny utterance.
  It is cancelled by `minSpeechMs`, as any blip is.
- Utterance ids never repeat within a streamer, even across `off`.
- `MODELS` URLs are pinned to the Hugging Face revision
  `ab43d895…`. The files live in `<userData>/models/nemotron-3.5-560ms-int8/`
  (`models.js` now creates subfolders), and the VAD is
  `<userData>/models/silero_vad.onnx`. The URLs were checked on 2026-12-09:
  `tokens.txt` and `silero_vad.onnx` hashes match, and the three ONNX sizes
  match.
- The popover button follows the hotkey: Activate / Wake up / Deactivate. In
  standby the tray menu has Wake up and Turn off.
- The tray icons were renamed `tray-activated*` → `tray-standby*`.
- Still present until later phases: `text.js` `cleanTranscript` /
  `trimRepeats` (Phase 4), `@fugood/whisper.node` (Phase 5), and
  `scripts/whisper-clips.js`, which hasn't worked since Phase 2 (delete it
  in Phase 5).

New: `scripts/streamer-smoke.js`. It runs the real engine and streamer on
WAV clips, each clip a fresh field followed by 1.5 s of silence, and applies
the edits to a string rather than typing. With `--realtime` it paces audio
like the mic and reports latency.

| Run (int8 560 ms, 4 threads, dev) | Identical to one stream | WER | First text after speech onset (median) | Commit after speech end (median) |
|---|---|---|---|---|
| preroll 300 ms | 5/20 | 25.9% | – | – |
| preroll 1000 ms, as fast as possible | 19/20 | 25.0% | – | – |
| preroll 1000 ms, real time | 19/20 | 25.0% | 0.92 s | 1.17 s (0.6 s of it is `endSilenceMs`) |

The one differing clip is 17 ("Bing bong, okay, let's keep going with the
list"): the stream is split differently. WER counts spoken-form numbers as
errors, as in Phase 0.

Tests: `test/streamer.test.js` rewritten (14 cases against a fake streaming
engine) and `test/state.test.js` updated for standby; `npm test` 56/56 and
`npm run lint` pass. The app booted with the new code on a scratch user-data
folder, models copied in: no errors and no download. **Not yet verified in
the real app:** dictation, sleep timer → standby, hotkey wake, focus switch,
turning off mid-utterance, and killing `cbb-speech` (3.9's manual checks).
These need the user at the keyboard, because the app types into the focused
window.

For Phase 7: lower `tailSec` (about 600 ms of real silence is fed before it
now); try `endSilenceMs` 400–500; check whether a shorter preroll is enough
with live mic audio, where background noise precedes speech instead of the
clips' digital lead-in.

## Phase 4 results (2026-12-09)

**Text:** passed through untouched. `src/speech/text.js` deleted.

**Hunk edits:** `src/typing/diff.js` is now getitout's hunk planner
(`computeHunks`, `planEdit` → `{ steps: [skip | replace], restoreRight }`),
counted in code points so one key press covers one emoji. `src/typing/play.js`
walks a plan over each platform's left/right/backspace/type primitives;
Windows, nut.js and Linux players all use it. The streamer emits
`{ steps, restoreRight, isFinal }` and the typist plays the plan. With one
change it costs the same as the old prefix/suffix diff; with two changes far
apart only the two changed runs are retyped. getitout also batches typing
through real VK keys (`VkKeyScanExW`) instead of paced unicode packets; that
was not ported (separate speed-up, Phase 7 candidate).

**Greedy repeat loop (clip 07, "Call me back at 555-0142"):**

- Every greedy run at 560 ms, int8 and fp32 alike, types 12× "five" where 3 are
  spoken. The partial timeline shows all 9 extras arrive in **one 560 ms
  chunk** (1.80 → 2.36 s): "at five" → "at five ×12". Real speech can't put
  11 words in 0.56 s, so this is the decoder, not the audio.
- Cause: RNN-T greedy decoding may emit several tokens per encoder frame.
  After "five five", the prediction network's context says "another five"
  and that narrowly beats blank on the same frames. Greedy commits to each
  step and never compares against the "emit blank" path, so it runs away
  until the per-frame symbol cap. Evidence that it's a near-tie with blank:
  `blankPenalty 0.5` (favours tokens) makes it 22 fives; negative values are
  ignored by sherpa for this model (−0.5, −1, −4 all identical).
- It depends on frame alignment, not the weights: int8 1120 ms is fine,
  fp32 1120 ms loops, and int8 560 ms with 1.0 s lead silence is fine.
- `modified_beam_search` (4 paths) on the same int8 model gives exactly
  "five five five", because a runaway path scores below the blank path
  and is pruned. Over the 20 clips WER is 23.2% vs greedy 24.1%, RTF 0.38
  vs 0.34, **but** it returns empty text for the one-word clips 14 and 18
  ("Bong, are you listening", "Captain") and drops some commas. So it's not
  a free swap.
- Fix still to be decided with the user. Hand-rolled repeat guards are
  out (user, 2026-12-09): prefer the stock decoder over our own patches.

**Why beam search returns empty text on clips 14/18 (2026-12-09):**

- It isn't a setting or a bug. Beam width 2/4/8, 0.3–1.0 s leading silence
  or faint noise, and 2 s extra tail all leave 18 ("Captain"), 19 ("Bing
  bong") and 20 ("Cap") empty under beam.
- Greedy is fragile on the same clips: empty on 19 and 20 alone, and on 18
  as soon as any lead-in is added. In the real Streamer (1 s preroll),
  18 comes out but 19 and 20 type nothing.
- Earlier speech in the same stream helps a little but doesn't fix it: after
  "Okay, sounds good" + 1 s, greedy gives "capital" / "bing bones" / nothing;
  beam drops all three.
- Mechanism: beam search compares whole running versions of the sentence,
  and each extra word has to earn its score. A lone, unusual word with no
  context (a made-up name) scores below the "no word" version and gets
  dropped. That's the same conservatism that removes the runaway fives.
  Greedy types any word that beats "no word" on a single frame, so it gets
  more lone words through (sometimes wrong) but can loop.
- Clips 13–20 were recorded for wake words (now removed) and are
  unusual names, the hardest case. Common short replies ("Yes.", "Thanks.",
  "Sounds good.") haven't been tested alone; clip 02 "Okay, sounds good"
  works under both. Need a few recorded clips of those before choosing.

**Decision (user, 2026-12-09): beam search.** `RECOGNIZER.decodingMethod
= 'modified_beam_search'`, `maxActivePaths: 4`, passed to the worker. Real
Streamer smoke: 19/20 identical to one-stream beam, WER 25.0% (55/220, same
as greedy through the Streamer), clip 07 "five five five", 14 and 18 now
empty. Real time: median first text 843 ms after speech starts, commit
1245 ms after it ends (greedy: 0.92 s / 1.17 s).

## Phase 5 results (2026-12-09)

- `@fugood/whisper.node` uninstalled (lockfile has no `@fugood` left); its
  build excludes removed; `asarUnpack` now covers `node_modules/sherpa-onnx-*/**`.
- `scripts/whisper-clips.js` deleted. Whisper mentions removed from
  comments, `scripts/wer.js` and `scripts/sandbox/test.ps1` (now waits for
  `nemotron-3.5-560ms-int8/encoder.int8.onnx` and greps `recognizer
  loaded|engine stopped`).
- README: Nemotron/sherpa credit, 680 MB first-run download, Off / Asleep /
  Awake states with hotkey wake, wake-word settings removed, link to notices.
  The mic usage string never mentioned Whisper.
- `THIRD_PARTY_NOTICES.md`: OpenMDW-1.1 text (from openmdw.ai), model
  origin (NVIDIA, sherpa-onnx int8 export), sherpa-onnx Apache-2.0, ONNX
  Runtime MIT, Silero VAD MIT. The model card has no copyright notice beyond
  "governed by OpenMDW-1.1", so none was invented. Packaged via
  `extraResources` as `resources/THIRD_PARTY_NOTICES.txt` (plus
  `LICENSE.txt`), outside the asar so the OS can open it; tray menu
  **Third-Party Notices** opens it.
- `npm run pack`: builds; sherpa addon and DLLs land in
  `app.asar.unpacked/node_modules/sherpa-onnx-win-x64` (23 MB). The packed
  exe (as Node) loads the addon through `app.asar` and decodes clip 07 with
  the app's beam config: "five five five oh one four two…". Packed
  `utilityProcess` was already proven in Phase 1 with the same unpack glob.
  `dist/win-unpacked` is 405 MB, mostly Electron (exe 202 MB); `resources/` 79 MB.
- Not done here: an installer build and sandbox run (`npm run dist`,
  `npm run sandbox-test`) — Phase 7. npm now warns that install scripts
  (electron, koffi, get-windows, uiohook-napi) aren't in an allow list;
  existing builds are intact and `install-app-deps` rebuilt the native
  modules during pack, so left alone.

### Standby removed (user, 2026-12-09)

Two states only, **Off** and **Awake**. The sleep timer (shown as "Auto-off
timer"; the setting key stays `sleepTimerSeconds`) turns the app Off, and
the hotkey toggles Off ↔ Awake. Keeping the model loaded is now internal:
`SpeechService` loads the engine on first activation and keeps it while
Off (mic stopped, typing session stopped, streamer `off`), releasing it
only on quit or when the worker crashes (`engineError` drops the dead
engine so the next activation reloads). Removed: `STATES.STANDBY`,
`controller.wake()`, the streamer's `standby` mode, the "Asleep" label,
the "Wake up / Turn off" tray items, the `--standby` CSS colour and
`assets/tray-standby*` (the one-eyed `active.png` source art is kept but
unused). Turning off still drops an utterance in progress; the timer only
fires after a stretch without speech, so nothing is in progress then.

## Phase 6 results (2026-12-09)

Kept brief: only the gaps. node --test, fakes only, no real model.

- `test/speech-service.test.js`: `SpeechService` with the engine, models,
  mic, streamer, typing and logger modules swapped in `require.cache` (no
  production change). Covers off → awake → off → awake loading the engine
  once and keeping it while off (mic stopped, typing session stopped,
  streamer `off`, status idle); a worker crash (`error` while
  `!engine.ready`) → error status, off, engine released and dropped, next
  activation loads a fresh one; an error while ready is only logged; off
  during the download ends off (model loaded, mic and typing never
  started); off and on again during the load ends awake, loaded once.
- `test/play.test.js`: `playPlan` over a two-hunk `planEdit` plays exactly
  left 9 / backspace 1 / left 22 / backspace 2 / type "y're" / right 31; an
  abort after the first fix sends nothing more (no Right presses home); an
  abort during typing skips the restore.
- `npm test`: 75 pass. `npm run lint` green.

## Phase 7 typing port (2026-12-09)

`src/typing/windows.js` now follows getItOut
`apps/desktop/src/main/pipeline/input-to-windows.ts` (branch
`wip/pairing-and-arrow-diff`), keeping our structure (`playEditWindows(plan,
shouldAbort)` → `playPlan` → `{ aborted }`, lazy koffi/user32).

- Real virtual keys: the focused window's layout
  (`GetForegroundWindow` → `GetWindowThreadProcessId` → `GetKeyboardLayout`,
  once per plan) and `VkKeyScanExW` per character, cached per plan. Plain
  and Shift keys count; anything with Ctrl/Alt (AltGr) or other modifier
  bits doesn't. Dead keys don't either: unlike getItOut, which only
  documents that, we check `MapVirtualKeyExW(vk, MAPVK_VK_TO_CHAR)`'s
  dead-key bit, since typing one would silently swallow the character.
- `splitInsertRuns`: maximal runs of layout keys go out as one batched
  `SendInput` (each shifted key wrapped in Shift down/up); characters the
  layout can't type (é/€ behind AltGr, smart quotes, emoji) use the existing
  paced `KEYEVENTF_UNICODE` path, one call per keydown/keyup, 15 ms apart.
  Surrogate halves never resolve, so pairs stay together.
- Settle delay `40 ms + 1 ms × events` after every batch (key runs,
  arrows, backspace), replacing the fixed 40 ms. Left/Right keep the
  extended-key flag; `shouldAbort` is checked between runs and before
  every unicode character.
- `playEditWindows` takes an optional third argument (the user32
  bindings) so tests pass a fake. `test/windows-typing.test.js` covers the
  resolver, run splitting, Shift-wrapped events, arrow/backspace flags, the
  delay, a full plan's SendInput calls and an abort mid-unicode run.
- Checked the real bindings load and resolve on this machine's layout
  without sending input (`a` plain, `A`/`!` Shift, `é`/`€` AltGr →
  fallback).
- Real use (user, 2026-12-09): types fast and well enough to dictate into
  a chat; batched runs make text land in visible chunks. Model quirks seen
  ("obviously" heard as "so", weak capitalization/punctuation) are left as
  stock behaviour.
- Inserted text is paced one key per `SendInput`, 10 ms apart
  (`KEY_PACE_MS`), for a smooth typing look; backspace and arrow runs stay
  batched. getItOut batched key runs too; the user tried pacing and chose
  it (2026-12-09), so the batched mode was removed.
- Review notes, not acted on (the user's own use, mouse-button hotkey):
  physically held Ctrl/Alt/Win turns real keys into shortcuts, and a tab
  character would be typed as a real Tab, which the focus guard treats as
  a focus change.

