# Captain Bing Bong

Local speech-to-text that types straight into whatever app you're focused on. Speech never leaves your machine: it runs [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (large-v3-turbo, q5_0) on-device, streaming text in as you talk.

Click the Captain's face in your tray (menu bar on macOS) to open settings. Right-click for the menu (on Linux, the menu opens on any click).

## Install (Windows)

1. Download `Captain-Bing-Bong-Setup-<version>.exe` from the [latest release](https://github.com/Brennnannn/Captain-Bing-Bong/releases/latest).
2. Open it. Windows will say **"Windows protected your PC"** because the app isn't signed: click **More info**, then **Run anyway**.
3. It installs itself (no admin needed) and opens. The Captain appears in your tray and starts downloading its speech model (about 575 MB, one time only).
4. When it says it's ready, press the hotkey or click **Activate** and start talking.

Updates download by themselves and install the next time you quit the app.

## States

| Tray icon | State | Meaning |
| --------- | ----- | ------- |
| empty circle | **Off** | Not listening. |
| one eye | **Activated** (asleep) | On, but only listening for a wake word. |
| full face | **Awake** | Listening and typing what you say. |

Activating (hotkey or button) starts **Awake**. After the sleep timer passes with no speech it drops to **Activated**; saying a wake word brings it back to **Awake**. On Windows/Linux the face sits on a white disc so it shows on dark and light taskbars.

## Settings

- **Activation hotkey**: toggles on/off from anywhere. Default `Ctrl+Shift+Space` (`⌘⇧Space` on macOS). Click the field and press a new combo; it needs a modifier unless it's an F-key. You can also click the field and press a side mouse button (Mouse 4/5), or a modifier + middle click. Mouse buttons are watched, not blocked, so the click still reaches the app under the cursor: binding Back will also go back in your browser.
- **Microphone**: which mic to listen to, or the system default. If the chosen mic is unplugged it uses the default until it's back.
- **Sleep timer**: seconds without speech, while awake, before a wake word is needed again. `0` = never sleep.
- **Wake words**: words or phrases that wake it. Matching ignores case, accents and punctuation, and only matches whole words.
- **Activate / Deactivate**: same as the hotkey.

Settings save as you change them, to `settings.json` in the app's user-data folder.

## TODO

1. Integrate UI package
2. Finalize artifacts

## License

[MIT](LICENSE)
