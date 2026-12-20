import { contextBridge, ipcRenderer } from 'electron'
import { API_METHODS, CHANGED, type Reply } from '../api'

const call = (method: string) => (...args: unknown[]): Promise<Reply> => ipcRenderer.invoke(method, ...args)

contextBridge.exposeInMainWorld('ensembleEvents', {
  onChange(listener: (what: string) => void): () => void {
    const handler = (_: unknown, what: string) => listener(what)
    ipcRenderer.on(CHANGED, handler)
    return () => { ipcRenderer.off(CHANGED, handler) }
  }
})

contextBridge.exposeInMainWorld('ensembleBridge', Object.fromEntries(API_METHODS.map((m) => [m, call(m)])))
