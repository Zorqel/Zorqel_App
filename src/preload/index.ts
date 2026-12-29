import { contextBridge, ipcRenderer } from 'electron'
import type { AppEvent } from '../shared/types'

// The main process checks the channel, the sender and the content of every message.
contextBridge.exposeInMainWorld('zorqel', {
  invoke: (channel: string, payload: unknown) => ipcRenderer.invoke(String(channel), payload),
  onEvent: (listener: (event: AppEvent) => void) => {
    const handler = (_: unknown, event: AppEvent) => listener(event)
    ipcRenderer.on('event', handler)
    return () => { ipcRenderer.off('event', handler) }
  }
})
