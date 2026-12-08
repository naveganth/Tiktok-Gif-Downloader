const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', {
  init: () => invoke('app:init'),

  listBrowsers: () => invoke('browsers:list'),
  ordinaryChrome: () => invoke('browser:ordinary'),
  connect: (endpoint, label) => invoke('browser:connect', endpoint, label),
  openAppBrowser: () => invoke('browser:open-app'),
  focusBrowser: () => invoke('browser:focus'),
  disconnect: () => invoke('browser:disconnect'),

  status: () => invoke('session:status'),
  retrySession: () => invoke('session:retry'),

  listConversations: () => invoke('conversations:list'),
  scanMedia: (uids) => invoke('media:scan', uids),
  download: (ids, destination) => invoke('media:download', ids, destination),
  cancelJob: () => invoke('job:cancel'),

  chooseFolder: (suggested) => invoke('dialog:choose-folder', suggested),
  chooseProfile: () => invoke('dialog:choose-profile'),
  importChromeProfile: () => invoke('chrome:import-profile'),
  importCookies: (text) => invoke('browser:import-cookies', text),

  pickStickerFiles: () => invoke('stickers:pick-files'),
  pickStickerFolder: () => invoke('stickers:pick-folder'),
  listDownloadedStickerMedia: () => invoke('stickers:list-downloaded'),
  convertStickers: (files, options) => invoke('stickers:convert', files, options),
  cancelStickers: () => invoke('stickers:cancel'),
  chooseStickerFolder: () => invoke('stickers:choose-folder'),
  exportStickers: (payload) => invoke('stickers:export', payload),
  openFolder: (folder) => invoke('app:open-folder', folder),

  onProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('job:progress', listener);
    return () => ipcRenderer.removeListener('job:progress', listener);
  },

  onStickerProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('sticker:progress', listener);
    return () => ipcRenderer.removeListener('sticker:progress', listener);
  },
});
