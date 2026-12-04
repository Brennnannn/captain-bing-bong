# Captain Bing Bong

A system tray / menu bar app built with [Electron](https://www.electronjs.org/).

Click the Captain's face in your tray (menu bar on macOS) to open settings. Right-click for the menu (on Linux, the menu opens on any click).

## States

| Tray icon | State | Meaning |
| --------- | ----- | ------- |
| empty circle | **Off** | Not listening. |
| one eye | **Activated** (asleep) | On, but only listening for a wake word. |
| full face | **Awake** | Listening and typing what you say. |

Activating (hotkey or button) starts **Awake**. After the sleep timer passes with no speech it drops to **Activated**; saying a wake word brings it back to **Awake**. On Windows/Linux the face sits on a white disc so it shows on dark and light taskbars.

## Settings

- **Activation hotkey**: toggles on/off from anywhere. Default `Ctrl+Shift+Space` (`⌘⇧Space` on macOS). Click the field and press a new combo; it needs a modifier unless it's an F-key. You can also click the field and press a side mouse button (Mouse 4/5), or a modifier + middle click. Mouse buttons are watched, not blocked, so the click still reaches the app under the cursor: binding Back will also go back in your browser.
- **Sleep timer**: seconds without speech, while awake, before a wake word is needed again. `0` = never sleep.
- **Wake words**: words or phrases that wake it. Matching ignores case, accents and punctuation, and only matches whole words.
- **Activate / Deactivate**: same as the hotkey.

Settings save as you change them, to `settings.json` in the app's user-data folder.

Local speech-to-text that types straight into whatever app you're focused on. Speech never leaves your machine: it runs [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (large-v3-turbo, q5_0) on-device, streaming text in as you talk.

## Getting started

```bash
npm install
npm start
```

## Scripts

| Command         | What it does                                        |
| --------------- | --------------------------------------------------- |
| `npm start`     | Run the app in development                          |
| `npm run lint`  | Syntax-check the source files                       |
| `npm test`      | Run unit tests                                      |
| `npm run icons` | Rebuild app and tray icons from `assets/source/` (Python + Pillow) |
| `npm run pack`  | Build an unpacked app into `dist/`                  |
| `npm run dist`  | Build installers (dmg/zip, nsis, AppImage/deb)      |

## Project layout

```
src/
  main.js            Main process: tray, popover, hotkey, context menu, IPC
  state.js           Off / activated / awake state machine + sleep timer
  settings.js        Settings defaults, validation, persistence
  wake.js            Wake-word matching
  input-hook.js      Shared system-wide input hook (uiohook)
  mouse-hotkey.js    Mouse-button hotkeys (globalShortcut only does keys)
  speech/            Whisper + VAD engine, model downloads, streaming, mic capture glue
  capture/           Hidden mic-capture page (getUserMedia + AudioWorklet at 16 kHz)
  preload.js         Safe bridge exposing `window.bingBong` to the UI
  renderer/          Popover UI (HTML/CSS/JS)
  typing/            Types text into the focused app (see below)
assets/
  tray-<state>Template*.png  macOS menu bar icons (auto-tinted for light/dark)
  tray-<state>*.png          Windows/Linux tray icons
  icon.png           App icon
  logo.png           Popover logo
  source/            Original artwork (logo, active, dormant) the icons are built from
scripts/
  build-icons.py     Builds icon.png, logo.png and the tray icons from assets/source/
```

## Speech recognition

- **Engine:** whisper.cpp via [`@fugood/whisper.node`](https://github.com/mybigday/whisper.node), with prebuilt binaries per platform. macOS uses Metal; Windows/Linux try Vulkan and fall back to CPU.
- **Models:** downloaded on first activation into the app's user-data folder (`models/`), checked against SHA-256, and resumed if interrupted. Nothing model-related is in the repo.
  - `ggml-large-v3-turbo-q5_0.bin` (574 MB) from [ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp)
  - `ggml-silero-v6.2.0.bin` (0.9 MB) VAD from [ggml-org/whisper-vad](https://huggingface.co/ggml-org/whisper-vad)
- **Streaming** (`src/speech/streamer.js`), modeled on whisper.cpp's `stream` example:
  1. The mic is captured at 16 kHz in a hidden window (`src/capture/`).
  2. Silero VAD splits audio into utterances (speech bounded by ~600 ms of silence).
  3. While you talk, the current utterance is re-transcribed back-to-back as fast as the hardware allows. Each new hypothesis is diffed against what's already typed, so only the changed tail is retyped.
  4. When you pause, the utterance gets a final pass and is committed. Utterances over 12 s are split at the quietest recent moment.
- **Asleep:** only the first few seconds of each utterance are transcribed, to check for a wake word. Nothing is typed, but focus is still tracked so spacing is right after you wake.
- **Off:** the mic is released and the model unloaded.
- **Focus changes:** clicking or switching apps mid-sentence drops the in-progress utterance, so text never lands in the wrong place.

Speed depends on hardware. On a GPU or Apple Silicon, text shows up within a fraction of a second of speaking; on a slow CPU it arrives in bigger, later chunks.

To test without a microphone, feed a WAV file through Chromium's fake capture device:

```bash
CBB_FAKE_MIC=/path/to/speech.wav npm start
```

## Typing into other apps

`src/typing/` takes text and sends it to the OS as keystrokes. Ported from getitout's desktop app.

| Platform | How it types | Needs |
| -------- | ------------ | ----- |
| Windows  | `SendInput` via koffi, Unicode code units, paced per character | nothing |
| macOS    | nut.js | Accessibility permission (System Settings → Privacy & Security → Accessibility) |
| Linux    | `xdotool` (X11) or `wtype` (Wayland); nut.js only if neither is installed | `xdotool` + `x11-utils`, or `wtype` |

How it behaves:

- **Edits, not retyping.** Producers send `{ truncate, append }` edits; `diffTranscript(previous, next)` turns a revised hypothesis into the minimal edit, so only the changed tail gets backspaced and retyped.
- **Serialized.** Edits queue and play one at a time so keystrokes never interleave.
- **Focus-safe.** During a session, a click, Tab, or foreground-window change immediately pauses typing and aborts anything mid-playback. Typing resumes only after the producer starts a fresh segment (it's asked via `onSegmentRequested`, and confirms with an `isFinal` edit), or after 2s.
- **Never types into itself.** While Captain Bing Bong's own window is focused, edits are dropped.

```js
const typing = require('./typing');
await typing.startSession({ onSegmentRequested: () => transcriber.newSegment() });
const { truncate, append } = typing.diffTranscript(lastSent, hypothesis);
typing.queueEdit(truncate, append, isFinal);
typing.stopSession();
```

Text is only typed while **Awake**.

## Notes

- **Tray-only:** no Dock icon on macOS (`LSUIElement`), no taskbar entry on Windows, and the app keeps running when the popover closes. Quit from the tray menu.
- **Single instance:** launching a second copy toggles the existing popover.
- **Security defaults:** `contextIsolation`, `sandbox`, no `nodeIntegration`, and a strict Content-Security-Policy in the renderer.

## License

[MIT](LICENSE)
