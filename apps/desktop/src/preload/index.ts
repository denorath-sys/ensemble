import { contextBridge, ipcRenderer } from 'electron'
import { API_METHODS, type Reply } from '../api'

const call = (method: string) => (...args: unknown[]): Promise<Reply> => ipcRenderer.invoke(method, ...args)

contextBridge.exposeInMainWorld('ensembleBridge', Object.fromEntries(API_METHODS.map((m) => [m, call(m)])))
