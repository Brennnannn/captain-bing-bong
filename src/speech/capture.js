'use strict';

// Main-process side of mic capture: a hidden window owns getUserMedia (only
// renderers can), and streams Float32 16 kHz chunks back over IPC.

const { BrowserWindow, ipcMain, session, systemPreferences } = require('electron');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { logger } = require('../typing/logger');

class MicCapture extends EventEmitter {
  constructor() {
    super();
    this.win = null;
    this.ready = null;
    this.wanted = false;

    ipcMain.on('capture:audio', (event, samples) => {
      if (!this.win || event.sender !== this.win.webContents || !this.wanted) return;
      const chunk = samples instanceof Float32Array ? samples : new Float32Array(samples.buffer || samples);
      this.emit('audio', chunk);
    });
    ipcMain.on('capture:status', (event, status) => {
      if (!this.win || event.sender !== this.win.webContents) return;
      if (status.ok) logger.info('mic: capturing', { device: status.label });
      else logger.error('mic: failed', status.error);
      this.emit('status', status);
    });
  }

  ensureWindow() {
    if (this.win) return this.ready;
    const ses = session.fromPartition('capture'); // isolated: only this page gets mic permission
    const page = path.join(__dirname, '..', 'capture', 'index.html');
    const isOurs = (url) => url && url.startsWith('file://') && decodeURIComponent(new URL(url).pathname).endsWith('/capture/index.html');
    ses.setPermissionRequestHandler((wc, permission, cb, details) =>
      cb(permission === 'media' && isOurs(details.requestingUrl || wc.getURL()))
    );
    ses.setPermissionCheckHandler((wc, permission, origin) => permission === 'media' && (!wc || isOurs(wc.getURL())));

    this.win = new BrowserWindow({
      show: false,
      webPreferences: {
        session: ses,
        preload: path.join(__dirname, '..', 'capture', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false, // hidden windows are throttled otherwise
      },
    });
    this.ready = new Promise((resolve) => ipcMain.once('capture:ready', resolve));
    this.win.loadFile(page);
    this.win.on('closed', () => {
      this.win = null;
      this.ready = null;
    });
    return this.ready;
  }

  async start() {
    this.wanted = true;
    if (process.platform === 'darwin') {
      const ok = await systemPreferences.askForMediaAccess('microphone');
      if (!ok) {
        this.emit('status', { ok: false, error: 'Microphone access denied in System Settings' });
        return;
      }
    }
    await this.ensureWindow();
    if (this.wanted) this.win.webContents.send('capture:command', 'start');
  }

  stop() {
    this.wanted = false;
    if (this.win) this.win.webContents.send('capture:command', 'stop');
  }

  destroy() {
    this.stop();
    if (this.win) this.win.destroy();
  }
}

module.exports = { MicCapture };
