import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from './shared'
const invoke = async (name: string, ...args: unknown[]) => {
  const reply = await ipcRenderer.invoke('assistant', name, ...args)
  if (reply.error) throw Error(reply.error)
  return reply.value
}
const api: Api = {
  updates: (op, token) => invoke('updates', op, token),
  mac: process.platform === 'darwin',
  catalog: (r, early) => invoke('catalog', r, early),
  save: (s) => invoke('save', s),
  connect: (op, k) => invoke('connect', op, k),
  macAccess: (action) => invoke('macAccess', action),
  run: (d) => invoke('run', d),
  stop: () => invoke('stop'),
  close: () => invoke('close'),
  copy: (t) => invoke('copy', t),
  replace: (id, t) => invoke('replace', id, t),
  onCapturing: (fn) => {
    ipcRenderer.on('capturing', () => fn())
  },
  onOpen: (fn) => {
    ipcRenderer.on('open', (_, data) => fn(data))
  },
  onFocusOriginal: (fn) => {
    ipcRenderer.on('focus-original', () => fn())
  },
  onSettings: (fn) => {
    ipcRenderer.on('settings', () => fn())
  },
  onShortcut: (allow) => {
    ipcRenderer.on('shortcut', () => void invoke(allow() ? 'capture' : 'focus').catch(() => {}))
  },
  onChunk: (fn) => {
    ipcRenderer.on('chunk', (_, id, delta) => fn(id, delta))
  },
}
contextBridge.exposeInMainWorld('assistant', api)
