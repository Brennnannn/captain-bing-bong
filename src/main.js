'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, screen, globalShortcut } = require('electron');
const path = require('node:path');
const typing = require('./typing');
const { logger } = require('./typing/logger');
const { createSettingsStore } = require('./settings');
const { StateController, STATES } = require('./state');

const isMac = process.platform === 'darwin';
const ASSETS = path.join(__dirname, '..', 'assets');

const STATE_LABELS = {
  [STATES.OFF]: 'Off',
  [STATES.ACTIVATED]: 'Asleep — say a wake word',
  [STATES.AWAKE]: 'Awake — listening',
};

let tray = null;
let popover = null;
let settings = null;
let controller = null;
let hotkeyError = null; // why the current hotkey couldn't be registered, if it couldn't
let registeredHotkey = null;

// Only one Captain at a time.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// ---- Tray icon ------------------------------------------------------------

const iconCache = new Map();
function trayIcon(state) {
  if (!iconCache.has(state)) {
    // On macOS, a "Template" image is tinted automatically for light/dark
    // menu bars; elsewhere the colored variant is used. The @2x file next
    // to each is picked up automatically on high-DPI screens.
    const file = isMac ? `tray-${state}Template.png` : `tray-${state}.png`;
    const image = nativeImage.createFromPath(path.join(ASSETS, file));
    if (isMac) image.setTemplateImage(true);
    iconCache.set(state, image);
  }
  return iconCache.get(state);
}

function refreshTray() {
  if (!tray) return;
  tray.setImage(trayIcon(controller.state));
  tray.setToolTip(`Captain Bing Bong — ${STATE_LABELS[controller.state]}`);
  if (process.platform === 'linux') tray.setContextMenu(buildContextMenu());
}

// ---- Popover window ---------------------------------------------------------

function createPopover() {
  popover = new BrowserWindow({
    width: 340,
    height: 500,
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
  // If it hides mid hotkey-capture, make sure the hotkey comes back.
  popover.on('hide', () => registerHotkey());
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

function showPopover() {
  positionPopover();
  popover.show();
  popover.focus();
}

function togglePopover() {
  if (popover.isVisible()) popover.hide();
  else showPopover();
}

// ---- Hotkey -------------------------------------------------------------------

function unregisterHotkey() {
  if (registeredHotkey) globalShortcut.unregister(registeredHotkey);
  registeredHotkey = null;
}

/** (Re)register the configured hotkey. Records an error if it can't be. */
function registerHotkey() {
  unregisterHotkey();
  const accel = settings.get().hotkey;
  hotkeyError = null;
  if (!accel) return;
  try {
    if (globalShortcut.register(accel, () => controller.toggle())) {
      registeredHotkey = accel;
    } else {
      hotkeyError = 'That shortcut is already taken by another app.';
    }
  } catch {
    hotkeyError = 'That shortcut isn’t valid.';
  }
  if (hotkeyError) logger.warn('hotkey registration failed', { accel, hotkeyError });
}

// ---- Tray menu ------------------------------------------------------------------

function buildContextMenu() {
  const on = controller.isOn;
  return Menu.buildFromTemplate([
    { label: STATE_LABELS[controller.state], enabled: false },
    { label: on ? 'Deactivate' : 'Activate', click: () => controller.toggle() },
    { label: 'Settings…', click: showPopover },
    { type: 'separator' },
    {
      label: 'Launch at Login',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      enabled: process.platform !== 'linux',
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    // Temporary: exercises the typing pipeline until speech input exists.
    { label: 'Debug: Type Test Phrase in 3s', enabled: !on, click: typeTestPhrase },
    { type: 'separator' },
    { label: 'Quit', accelerator: isMac ? 'Command+Q' : 'Ctrl+Q', click: () => app.quit() },
  ]);
}

function createTray() {
  tray = new Tray(trayIcon(controller.state));
  if (process.platform === 'linux') {
    // Many Linux trays only support a context menu, not click events.
    tray.setContextMenu(buildContextMenu());
  } else {
    tray.on('click', togglePopover);
    tray.on('right-click', () => tray.popUpContextMenu(buildContextMenu()));
  }
  refreshTray();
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

// ---- State changes ------------------------------------------------------------

function snapshot() {
  return {
    state: controller.state,
    stateLabel: STATE_LABELS[controller.state],
    settings: settings.get(),
    hotkeyError,
  };
}

function broadcast() {
  if (popover && !popover.isDestroyed()) popover.webContents.send('app:update', snapshot());
}

async function onStateChange(state, prev) {
  logger.info('state change', { from: prev, to: state });
  refreshTray();
  broadcast();
  // Only type while awake. (Speech engine start/stop will hook in here too.)
  try {
    if (state === STATES.AWAKE && !typing.isSessionActive()) await typing.startSession();
    else if (state !== STATES.AWAKE && typing.isSessionActive()) typing.stopSession();
  } catch (error) {
    logger.error('failed to switch typing session', error);
  }
}

// ---- IPC from the renderer (see preload.js) ---------------------------------

ipcMain.handle('app:get', () => snapshot());
ipcMain.handle('app:toggle', () => {
  controller.toggle();
  return snapshot();
});
ipcMain.handle('settings:update', (_event, partial) => {
  settings.update(partial);
  // Always re-register when a hotkey was sent: it was released for capture,
  // even if the user re-recorded the same one.
  if (partial && typeof partial === 'object' && 'hotkey' in partial) registerHotkey();
  controller.settingsChanged();
  broadcast();
  return snapshot();
});
// While the user is recording a new hotkey, release the current one so
// pressing it reaches the window instead of toggling the app.
ipcMain.on('hotkey:capture', (_event, capturing) => {
  if (capturing) unregisterHotkey();
  else registerHotkey();
});
ipcMain.on('app:hide', () => popover && popover.hide());
ipcMain.on('app:quit', () => app.quit());

app.on('second-instance', () => {
  if (popover && tray) showPopover();
});

app.whenReady().then(() => {
  // Tray-only: no Dock icon on macOS.
  if (isMac && app.dock) app.dock.hide();

  settings = createSettingsStore(app.getPath('userData'));
  controller = new StateController({ getSettings: () => settings.get() });
  controller.on('change', onStateChange);

  createPopover();
  createTray();
  registerHotkey();
});

// Keep running in the tray when all windows are closed.
app.on('window-all-closed', (e) => e.preventDefault());

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (typing.isSessionActive()) typing.stopSession();
});
