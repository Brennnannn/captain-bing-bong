# Captain Bing Bong

Local speech-to-text that types straight into whatever app you're focused on. Speech never leaves your machine: it runs NVIDIA's [Nemotron 3.5 ASR streaming](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) model (0.6B, [int8 sherpa-onnx export](https://huggingface.co/csukuangfj2/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11)) on-device through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), streaming text in as you talk.

Click the Captain's face in your tray (menu bar on macOS) to open settings. Right-click for the menu (on Linux, the menu opens on any click).

## Install (Windows)

1. Download `Captain-Bing-Bong-Setup-<version>.exe` from the [latest release](https://github.com/Brennnannn/Captain-Bing-Bong/releases/latest).
2. Open it. Windows will say **"Windows protected your PC"** because the app isn't signed: click **More info**, then **Run anyway**.
3. It installs itself (no admin needed) and opens. The Captain appears in your tray and starts downloading its speech model (about 680 MB, one time only).
4. When it says it's ready, press the hotkey or click **Activate** and start talking.

Updates download by themselves and install the next time you quit the app.

## States

| Tray icon | State | Meaning |
| --------- | ----- | ------- |
| empty circle | **Off** | Not listening; mic off. |
| full face | **Awake** | Listening and typing what you say. |

The hotkey or **Activate** turns it on; the hotkey or **Deactivate** turns it off. It also turns itself off after the auto-off timer passes with no speech. The speech model stays loaded after the first time it's turned on, so turning it on again is instant. On Windows/Linux the face sits on a white disc so it shows on dark and light taskbars.

## Settings

- **Activation hotkey**: toggles on/off from anywhere. Default `Ctrl+Shift+Space` (`⌘⇧Space` on macOS). Click the field and press a new combo; it needs a modifier unless it's an F-key. You can also click the field and press a side mouse button (Mouse 4/5), or a modifier + middle click. Mouse buttons are watched, not blocked, so the click still reaches the app under the cursor: binding Back will also go back in your browser.
- **Microphone**: which mic to listen to, or the system default. If the chosen mic is unplugged it uses the default until it's back.
- **Auto-off timer**: seconds without speech before it turns itself off. `0` = never.
- **Activate / Deactivate**: same as the hotkey.

Settings save as you change them, to `settings.json` in the app's user-data folder.

## TODO

1. Integrate UI package
2. Release artifacts: build and publish the Windows installer as a GitHub Release, so there's one URL to send people that downloads the `.exe`.
3. Windows only: macOS and Linux already have built-in dictation, and this is a personal project, so remove the macOS/Linux code (nut.js and xdotool/wtype typing, macOS tray templates and permissions, Linux tray quirks, mac/linux build targets) and unify on the Windows path.

## License

[MIT](LICENSE). The speech model and libraries have their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
