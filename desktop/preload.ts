import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from './bridge';

const bridge: DesktopBridge = {
  mode: process.argv.includes('--mu-mode=screensaver') ? 'screensaver' : 'manual',
  reportRenderer: (name) => ipcRenderer.send('mu:renderer', name),
  toggleFullscreen: () => ipcRenderer.send('mu:toggle-fullscreen'),
  exit: () => ipcRenderer.send('mu:exit'),
};

contextBridge.exposeInMainWorld('desktop', bridge);
