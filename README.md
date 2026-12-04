# Captain Bing Bong

A system tray / menu bar app built with [Electron](https://www.electronjs.org/).

Click the bell in your tray (menu bar on macOS) to open a small popover window. Right-click for the menu (on Linux, the menu opens on any click).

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
| `npm run icons` | Regenerate the placeholder icons in `assets/`       |
| `npm run pack`  | Build an unpacked app into `dist/`                  |
| `npm run dist`  | Build installers (dmg/zip, nsis, AppImage/deb)      |

## Project layout

```
src/
  main.js            Main process: tray, popover window, context menu, IPC
  preload.js         Safe bridge exposing `window.bingBong` to the UI
  renderer/          Popover UI (HTML/CSS/JS)
assets/
  trayTemplate*.png  macOS menu bar icon (auto-tinted for light/dark)
  tray*.png          Windows/Linux tray icon
  icon.png           App icon
scripts/
  generate-icons.js  Makes placeholder icons with no dependencies
```

## Notes

- **Tray-only:** no Dock icon on macOS (`LSUIElement`), no taskbar entry on Windows, and the app keeps running when the popover closes. Quit from the tray menu.
- **Single instance:** launching a second copy toggles the existing popover.
- **Security defaults:** `contextIsolation`, `sandbox`, no `nodeIntegration`, and a strict Content-Security-Policy in the renderer.

## License

[MIT](LICENSE)
