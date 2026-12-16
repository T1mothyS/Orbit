/** Minimal, context-isolated bridge for the Electron shell. */
// Sandboxed preload scripts run as classic scripts with Electron’s limited require.
const { contextBridge, ipcRenderer }: typeof import('electron') = require('electron');

contextBridge.exposeInMainWorld('electronAPI', Object.freeze({
  minimizeWindow: () => ipcRenderer.send('window-minimize'),
  maximizeWindow: () => ipcRenderer.send('window-maximize'),
  closeWindow: () => ipcRenderer.send('window-close'),
  showNotification: (title: string, body: string) => ipcRenderer.invoke('show-notification', { title, body }),
  platform: process.platform,
}));
