import { contextBridge, ipcRenderer } from 'electron'
import { API_METHODS } from '../shared/api'

const CHANNELS = ['engine', 'settings', 'download', 'session', 'speakers', 'completion', 'overlay', 'look']

contextBridge.exposeInMainWorld('api', {
  ...Object.fromEntries(API_METHODS.map((m) => [m, (...a: unknown[]) => ipcRenderer.invoke(m, ...a)])),
  on(channel: string, fn: (data: unknown) => void): () => void {
    if (!CHANNELS.includes(channel)) throw new Error('unknown channel')
    const h = (_: unknown, data: unknown): void => fn(data)
    ipcRenderer.on(channel, h)
    return () => ipcRenderer.off(channel, h)
  }
})
