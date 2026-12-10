'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, screen, globalShortcut, Notification, shell } = require('electron');
const path = require('node:path');
const typing = require('./typing');
const { logger } = require('./typing/logger');
const { createSettingsStore } = require('./settings');
const { StateController, STATES } = require('./state');
const { SpeechService, modelsDirFor } = require('./speech');
const inputHook = require('./input-hook');
const { parseMouseBinding, MouseHotkey } = require('./mouse-hotkey');

// Test hook: feed a WAV file in place of the microphone (Chromium's fake
// capture device), e.g. CBB_FAKE_MIC=/path/to/speech.wav npm start
if (process.env.CBB_FAKE_MIC) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.CBB_FAKE_MIC);
}

// Test hook: run as a fresh install with its own settings/models folder,
// e.g. CBB_USER_DATA=/path/to/empty-folder npm start
if (process.env.CBB_USER_DATA) app.setPath('userData', process.env.CBB_USER_DATA);

const isMac = process.platform === 'darwin';
const ASSETS = path.join(__dirname, '..', 'assets');

function stateLabel(state = controller.state) {
  return state === STATES.AWAKE ? 'Awake — listening' : 'Off';
}

let tray = null;
let popover = null;
let settings = null;
let controller = null;
let speech = null;
let hotkeyError = null; // why the current hotkey couldn't be registered, if it couldn't
let registeredHotkey = null;
let firstRun = false; // first launch: show a welcome in the popover until first activation
const mouseHotkey = new MouseHotkey(inputHook);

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

function speechStatusLabel(status) {
  switch (status.phase) {
    case 'downloading': {
      const mb = (n) => Math.round(n / 1e6);
      return `Downloading speech model… ${Math.floor((100 * status.received) / status.total)}% (${mb(status.received)} / ${mb(status.total)} MB)`;
    }
    case 'loading':
      return 'Loading speech model…';
    case 'error':
      return status.message;
    default:
      return '';
  }
}

function refreshTray() {
  if (!tray) return;
  tray.setImage(trayIcon(controller.state));
  const detail = speech && speechStatusLabel(speech.status);
  tray.setToolTip(`Captain Bing Bong — ${detail || stateLabel()}`);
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
  // Pick up mics plugged in while we weren't looking.
  if (speech) speech.mic.refreshDevices().catch(() => {});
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
  mouseHotkey.unregister();
}

/** (Re)register the configured hotkey. Records an error if it can't be. */
function registerHotkey() {
  unregisterHotkey();
  const accel = settings.get().hotkey;
  hotkeyError = null;
  if (!accel) return;
  const mouse = parseMouseBinding(accel);
  if (mouse) {
    // Mouse buttons: globalShortcut can't do these, so use the input hook.
    if (mouse.error) hotkeyError = mouse.error;
    else {
      try {
        mouseHotkey.register(mouse, () => controller.toggle());
      } catch (error) {
        logger.error('mouse hotkey: input hook failed', error);
        hotkeyError = 'Couldn’t watch the mouse for that button.';
      }
    }
    if (hotkeyError) logger.warn('hotkey registration failed', { accel, hotkeyError });
    return;
  }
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

/** The hotkey as people would write it, for messages. */
function hotkeyLabel() {
  const accel = settings.get().hotkey;
  if (!accel) return 'the hotkey';
  return accel
    .split('+')
    .map((p) => ({ CommandOrControl: isMac ? 'Cmd' : 'Ctrl', Super: 'Win', Mouse3: 'middle click', Mouse4: 'Mouse 4', Mouse5: 'Mouse 5' })[p] || p)
    .join('+');
}

// ---- Updates --------------------------------------------------------------------

// Packaged builds check GitHub Releases on launch and every few hours. A
// new version downloads in the background, Windows shows a notification,
// and it installs the next time the app quits.
function startAutoUpdates() {
  if (!app.isPackaged) return;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.logger = logger;
  const check = () => autoUpdater.checkForUpdatesAndNotify().catch((error) => logger.warn('update check failed', String(error)));
  check();
  setInterval(check, 6 * 60 * 60 * 1000).unref();
}

// ---- Tray menu ------------------------------------------------------------------

// Licenses for the speech model and runtime (OpenMDW-1.1 requires shipping
// its text). Packaged builds keep the file in resources/, outside the asar,
// so the system viewer can open it, and as .txt so every OS has a viewer.
function openNotices() {
  const file = app.isPackaged
    ? path.join(process.resourcesPath, 'THIRD_PARTY_NOTICES.txt')
    : path.join(__dirname, '..', 'THIRD_PARTY_NOTICES.md');
  shell.openPath(file).then((error) => {
    if (error) logger.warn('could not open third-party notices', { file, error });
  });
}

function buildContextMenu() {
  const on = controller.isOn;
  return Menu.buildFromTemplate([
    { label: stateLabel(), enabled: false },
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
    { label: 'Third-Party Notices', click: openNotices },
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

// ---- State changes ------------------------------------------------------------

function snapshot() {
  return {
    state: controller.state,
    stateLabel: stateLabel(),
    settings: settings.get(),
    hotkeyError,
    firstRun,
    mics: speech.mic.devices,
    micNotice: speech.mic.notice,
    speech: { ...speech.status, label: speechStatusLabel(speech.status) },
  };
}

function broadcast() {
  if (popover && !popover.isDestroyed()) popover.webContents.send('app:update', snapshot());
}

function onStateChange(state, prev) {
  logger.info('state change', { from: prev, to: state });
  if (state !== STATES.OFF) firstRun = false;
  refreshTray();
  broadcast();
  // Mic, model and typing follow the state (typing only while awake).
  speech.sync();
}

// Download progress fires very often; keep UI updates to a few per second.
let statusTimer = null;
function onSpeechStatus(status) {
  if (status.phase !== 'downloading') {
    clearTimeout(statusTimer);
    statusTimer = null;
    refreshTray();
    broadcast();
  } else if (!statusTimer) {
    statusTimer = setTimeout(() => {
      statusTimer = null;
      refreshTray();
      broadcast();
    }, 250);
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
  speech.settingsChanged();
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
  // Notifications on Windows are attributed to this id (matches build.appId).
  if (process.platform === 'win32') app.setAppUserModelId('com.cbb.app');

  settings = createSettingsStore(app.getPath('userData'));
  firstRun = settings.isNew;
  if (firstRun) settings.update({}); // write the file, so the next launch isn't a first run
  controller = new StateController({ getSettings: () => settings.get() });
  controller.on('change', onStateChange);
  speech = new SpeechService({
    controller,
    getSettings: () => settings.get(),
    modelsDir: modelsDirFor(app.getPath('userData')),
  });
  speech.on('status', onSpeechStatus);
  speech.mic.on('devices', broadcast);
  // Load the device list up front so the picker is filled when first opened.
  speech.mic.refreshDevices().catch((error) => logger.warn('mic: device list failed', error));

  createPopover();
  createTray();
  registerHotkey();

  // First launch: open the popover so people see the app and the download.
  // A short delay lets the tray icon get its on-screen position first.
  if (firstRun) popover.webContents.once('did-finish-load', () => setTimeout(showPopover, 300));

  // Download the speech model now, not on first activation.
  speech.on('downloaded', () => {
    if (!Notification.isSupported() || controller.isOn) return;
    new Notification({
      title: 'Captain Bing Bong is ready',
      body: `Press ${hotkeyLabel()} or click Activate to start talking.`,
      icon: path.join(ASSETS, 'icon.png'),
    }).show();
  });
  speech.prefetch();
  startAutoUpdates();
});

// Keep running in the tray when all windows are closed.
app.on('window-all-closed', (e) => e.preventDefault());

let quitting = false;
app.on('will-quit', (e) => {
  globalShortcut.unregisterAll();
  mouseHotkey.unregister();
  if (typing.isSessionActive()) typing.stopSession();
  if (speech && !quitting) {
    // Free the model cleanly before exiting.
    quitting = true;
    e.preventDefault();
    speech.shutdown().finally(() => app.quit());
  }
});
