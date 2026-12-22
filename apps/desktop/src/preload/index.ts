import { contextBridge, ipcRenderer } from 'electron'
import { API_METHODS, CHANGED, GO, TYPING, type Place, type Reply } from '../api'

const call = (method: string) => (...args: unknown[]): Promise<Reply> => ipcRenderer.invoke(method, ...args)

function on<A extends unknown[]>(channel: string, listener: (...args: A) => void): () => void {
  const handler = (_: unknown, ...args: unknown[]) => listener(...(args as A))
  ipcRenderer.on(channel, handler)
  return () => { ipcRenderer.off(channel, handler) }
}

contextBridge.exposeInMainWorld('ensembleEvents', {
  onChange: (listener: (what: string) => void) => on(CHANGED, listener),
  onTyping: (listener: (key: string, text: string) => void) => on(TYPING, listener),
  onGo: (listener: (place: Place) => void) => on(GO, listener)
})

contextBridge.exposeInMainWorld('ensembleBridge', Object.fromEntries(API_METHODS.map((m) => [m, call(m)])))
