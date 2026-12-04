'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('captureBridge', {
  audio: (samples) => ipcRenderer.send('capture:audio', samples),
  status: (s) => ipcRenderer.send('capture:status', s),
  ready: () => ipcRenderer.send('capture:ready'),
  onCommand: (fn) => ipcRenderer.on('capture:command', (_e, cmd) => fn(cmd)),
});
