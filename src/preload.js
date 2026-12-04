'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bingBong', {
  get: () => ipcRenderer.invoke('app:get'),
  toggle: () => ipcRenderer.invoke('app:toggle'),
  updateSettings: (partial) => ipcRenderer.invoke('settings:update', partial),
  setCapturingHotkey: (capturing) => ipcRenderer.send('hotkey:capture', capturing),
  onUpdate: (fn) => ipcRenderer.on('app:update', (_event, snap) => fn(snap)),
  platform: process.platform,
  hide: () => ipcRenderer.send('app:hide'),
  quit: () => ipcRenderer.send('app:quit'),
});
