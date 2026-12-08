const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('ovApi', {
  onData: (cb) => ipcRenderer.on('ov:data', (_e, d) => cb(d)),
  onCfg: (cb) => ipcRenderer.on('ov:cfg', (_e, c) => cb(c)),
});
