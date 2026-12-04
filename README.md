# Captain Bing Bong

A system tray / menu bar app built with [Electron](https://www.electronjs.org/).

Click the bell in your tray (menu bar on macOS) to open a small popover window. Right-click for the menu (on Linux, the menu opens on any click).

Goal: local speech-to-text that types straight into whatever app you're focused on. The text-output side is in place (`src/typing/`); speech input (Whisper) comes next.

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
| `npm run icons` | Regenerate the placeholder icons in `assets/`       |
| `npm run pack`  | Build an unpacked app into `dist/`                  |
| `npm run dist`  | Build installers (dmg/zip, nsis, AppImage/deb)      |

## Project layout

```
src/
  main.js            Main process: tray, popover window, context menu, IPC
  preload.js         Safe bridge exposing `window.bingBong` to the UI
  renderer/          Popover UI (HTML/CSS/JS)
  typing/            Types text into the focused app (see below)
assets/
  trayTemplate*.png  macOS menu bar icon (auto-tinted for light/dark)
  tray*.png          Windows/Linux tray icon
  icon.png           App icon
scripts/
  generate-icons.js  Makes placeholder icons with no dependencies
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

The tray menu has a temporary **Type Test Phrase in 3s** item: pick it, click into any text field, and it types a phrase, then revises its last word.

## Notes

- **Tray-only:** no Dock icon on macOS (`LSUIElement`), no taskbar entry on Windows, and the app keeps running when the popover closes. Quit from the tray menu.
- **Single instance:** launching a second copy toggles the existing popover.
- **Security defaults:** `contextIsolation`, `sandbox`, no `nodeIntegration`, and a strict Content-Security-Policy in the renderer.

## License

[MIT](LICENSE)
