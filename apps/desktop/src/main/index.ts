import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase, ProjectStore, UserError } from '@ensemble/core'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { API_METHODS, type EnsembleApi, type Reply } from '../api'

const here = fileURLToPath(new URL('.', import.meta.url))
const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
let window: BrowserWindow | null = null

function createApi(store: ProjectStore): EnsembleApi {
  return {
    listProjects: async () => store.list(),
    openProject: async (id) => store.open(id),
    createProject: (input) => store.create(input),
    openFolder: (input) => store.openFolder(input),
    updateProject: async (id, change) => store.update(id, change),
    forgetProject: async (id) => store.forget(id),
    revealProject: async (id) => {
      const problem = await shell.openPath(store.get(id).path)
      if (problem) throw new UserError('The folder could not be opened.')
    },
    defaultParentDir: async () => {
      const developer = join(app.getPath('home'), 'Developer')
      return existsSync(developer) ? developer : app.getPath('documents')
    },
    chooseFolder: async (title) => {
      const options = { title, message: title, properties: ['openDirectory' as const, 'createDirectory' as const] }
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
      return result.canceled ? null : (result.filePaths[0] ?? null)
    }
  }
}

function registerApi(api: EnsembleApi): void {
  for (const method of API_METHODS) {
    ipcMain.handle(method, async (event, ...args): Promise<Reply> => {
      if (!window || event.senderFrame !== window.webContents.mainFrame) return { ok: false, message: 'Not allowed.' }
      try {
        const handler = api[method] as (...a: unknown[]) => Promise<unknown>
        return { ok: true, value: await handler(...args) }
      } catch (error) {
        if (error instanceof UserError) return { ok: false, message: error.message }
        console.error(`${method} failed`, error)
        return { ok: false, message: 'Something went wrong. Please try again.' }
      }
    })
  }
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: 'Ensemble',
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => { window = null })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  void (devUrl ? window.loadURL(devUrl) : window.loadFile(join(here, '../renderer/index.html')))
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!window) return createWindow()
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  void app.whenReady().then(() => {
    const dataDir = app.getPath('userData')
    mkdirSync(dataDir, { recursive: true })
    try {
      const db = openDatabase(join(dataDir, 'ensemble.db'))
      app.on('will-quit', () => db.close())
      registerApi(createApi(new ProjectStore(db)))
    } catch (error) {
      console.error('Database could not be opened', error)
      dialog.showErrorBox('Ensemble could not open its data', `${error instanceof Error ? error.message : error}\n\n${dataDir}`)
      return app.exit(1)
    }
    createWindow()
    app.on('activate', () => { if (!window) createWindow() })
  })

  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
}
