const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('winCtl', {
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
  close: () => ipcRenderer.send('win:close'),
  onState: (cb) => ipcRenderer.on('win:state', (_e, maximized) => cb(maximized))
});

contextBridge.exposeInMainWorld('lib', {
  list: () => ipcRenderer.invoke('lib:list'),
  read: (file) => ipcRenderer.invoke('lib:read', file),
  reveal: () => ipcRenderer.invoke('lib:reveal'),
  getFavorites: () => ipcRenderer.invoke('fav:get'),
  setFavorites: (paths) => ipcRenderer.invoke('fav:set', paths),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  readClipboard: () => ipcRenderer.invoke('clip:read'),
  download: (url) => ipcRenderer.invoke('dl:start', url),
  onProgress: (cb) => ipcRenderer.on('dl:progress', (_e, p) => cb(p)),
  checkDeps: (refresh) => ipcRenderer.invoke('deps:check', refresh),
  installDeps: () => ipcRenderer.invoke('deps:install'),
  onDepsProgress: (cb) => ipcRenderer.on('deps:progress', (_e, p) => cb(p)),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url)
});
