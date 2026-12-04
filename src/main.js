'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, screen } = require('electron');
const path = require('node:path');
const typing = require('./typing');

const isMac = process.platform === 'darwin';
const ASSETS = path.join(__dirname, '..', 'assets');

let tray = null;
let popover = null;

// Only one Captain at a time.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

function trayIcon() {
  // On macOS, a "Template" image is recolored automatically for light/dark menu bars.
  const file = isMac ? 'trayTemplate.png' : 'tray.png';
  const image = nativeImage.createFromPath(path.join(ASSETS, file));
  if (isMac) image.setTemplateImage(true);
  return image;
}

function createPopover() {
  popover = new BrowserWindow({
    width: 320,
    height: 380,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: isMac,
    backgroundColor: isMac ? '#00000000' : '#1e1f24',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  popover.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Hide when the user clicks elsewhere, like a native tray popover.
  popover.on('blur', () => {
    if (!popover.webContents.isDevToolsOpened()) popover.hide();
  });
}

function positionPopover() {
  const trayBounds = tray.getBounds();
  const winBounds = popover.getBounds();
  const display = screen.getDisplayNearestPoint({ x: trayBounds.x, y: trayBounds.y });
  const area = display.workArea;

  let x = Math.round(trayBounds.x + trayBounds.width / 2 - winBounds.width / 2);
  // Tray at the top (macOS, many Linux DEs) vs. bottom (Windows taskbar).
  const trayAtTop = trayBounds.y < area.y + area.height / 2;
  let y = trayAtTop
    ? Math.round(trayBounds.y + trayBounds.height + 4)
    : Math.round(trayBounds.y - winBounds.height - 4);

  // Some Linux trays report empty bounds; fall back to the top-right corner.
  if (trayBounds.width === 0 && trayBounds.height === 0) {
    x = area.x + area.width - winBounds.width - 8;
    y = area.y + 8;
  }

  x = Math.max(area.x, Math.min(x, area.x + area.width - winBounds.width));
  y = Math.max(area.y, Math.min(y, area.y + area.height - winBounds.height));
  popover.setPosition(x, y, false);
}

function togglePopover() {
  if (popover.isVisible()) {
    popover.hide();
  } else {
    positionPopover();
    popover.show();
    popover.focus();
  }
}

function buildContextMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open Captain Bing Bong', click: togglePopover },
    { type: 'separator' },
    // Temporary: exercises the typing pipeline until speech input exists.
    { label: 'Type Test Phrase in 3s', click: typeTestPhrase },
    { type: 'separator' },
    {
      label: 'Launch at Login',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      enabled: process.platform !== 'linux',
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    { type: 'separator' },
    { label: 'Quit', accelerator: isMac ? 'Command+Q' : 'Ctrl+Q', click: () => app.quit() },
  ]);
}

// Gives you 3 seconds to click into a text field, then types a phrase,
// revises its last word via a diff, and ends the session.
async function typeTestPhrase() {
  if (typing.isSessionActive()) return;
  popover.hide();
  await typing.startSession();
  await new Promise((r) => setTimeout(r, 3000));
  let sent = '';
  for (const next of ['Ahoy from Captain', 'Ahoy from Captain Bing Bang', 'Ahoy from Captain Bing Bong!']) {
    const { truncate, append } = typing.diffTranscript(sent, next);
    await typing.queueEdit(truncate, append);
    sent = next;
  }
  await typing.drain();
  typing.stopSession();
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip('Captain Bing Bong');

  if (process.platform === 'linux') {
    // Many Linux trays only support a context menu, not click events.
    tray.setContextMenu(buildContextMenu());
  } else {
    tray.on('click', togglePopover);
    tray.on('right-click', () => tray.popUpContextMenu(buildContextMenu()));
  }
}

// IPC from the renderer (see preload.js for the exposed API).
ipcMain.handle('app:info', () => ({
  name: app.getName(),
  version: app.getVersion(),
  platform: process.platform,
}));
ipcMain.on('app:hide', () => popover && popover.hide());
ipcMain.on('app:quit', () => app.quit());

app.on('second-instance', () => {
  if (popover && tray) togglePopover();
});

app.whenReady().then(() => {
  // Tray-only: no Dock icon on macOS.
  if (isMac && app.dock) app.dock.hide();
  createPopover();
  createTray();
});

// Keep running in the tray when all windows are closed.
app.on('window-all-closed', (e) => e.preventDefault());

app.on('will-quit', () => {
  if (typing.isSessionActive()) typing.stopSession();
});
