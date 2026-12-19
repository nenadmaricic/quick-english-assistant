import { contextBridge, ipcRenderer } from 'electron'
import type { BarChoice, BarMenu } from './shared'
contextBridge.exposeInMainWorld('quickBar', {
  mac: process.platform === 'darwin',
  send: (name: string, choice?: BarChoice) => ipcRenderer.send('bar', name, choice),
  listen: (cb: (menu: BarMenu | null | false) => void) => {
    ipcRenderer.on('bar-state', (_, menu) => cb(menu))
  },
})
