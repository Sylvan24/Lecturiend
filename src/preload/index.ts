import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { API_METHODS } from '../shared/api'

const CHANNELS = ['engine', 'settings', 'download', 'session', 'speakers', 'completion', 'overlay', 'look', 'pack', 'power', 'engines', 'cuda', 'update', 'acceleration']

contextBridge.exposeInMainWorld('api', {
  ...Object.fromEntries(API_METHODS.map((m) => [m, (...a: unknown[]) => ipcRenderer.invoke(m, ...a)])),
  /** Path of a dropped file on disk. */
  pathOf: (file: File): string => webUtils.getPathForFile(file),
  on(channel: string, fn: (data: unknown) => void): () => void {
    if (!CHANNELS.includes(channel)) throw new Error('unknown channel')
    const h = (_: unknown, data: unknown): void => fn(data)
    ipcRenderer.on(channel, h)
    return () => ipcRenderer.off(channel, h)
  }
})
