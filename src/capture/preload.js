'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('captureBridge', {
  audio: (samples) => ipcRenderer.send('capture:audio', samples),
  status: (s) => ipcRenderer.send('capture:status', s),
  devices: (list) => ipcRenderer.send('capture:devices', list),
  ready: () => ipcRenderer.send('capture:ready'),
  onCommand: (fn) => ipcRenderer.on('capture:command', (_e, msg) => fn(msg)),
});
