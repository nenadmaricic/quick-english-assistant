import { contextBridge, ipcRenderer } from 'electron'
import type { BarChoice, BarState } from './shared'
contextBridge.exposeInMainWorld('quickBar', {
  mac: process.platform === 'darwin',
  send: (name: string, choice?: BarChoice) => ipcRenderer.send('bar', name, choice),
  listen: (cb: (state: BarState) => void) => {
    ipcRenderer.on('bar-state', (_, menu) => cb(menu))
  },
})
