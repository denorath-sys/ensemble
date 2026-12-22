import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { capture, catalogAdapters, createAdapters, findProgram } from '@ensemble/adapters'
import { Attachments, Chats, Connectors, ELEVENLABS, openDatabase, ProjectStore, readSetting, Results, saveSetting, TaskRunner, UserError, type ConnectorPreset } from '@ensemble/core'
import { app, BrowserWindow, dialog, ipcMain, Notification, powerSaveBlocker, shell } from 'electron'
import { agentKey, answerKey, API_METHODS, CHANGED, GO, TYPING, type EnsembleApi, type Reply } from '../api'
import { APP_ORIGIN, registerAppScheme, serveApp } from './app-protocol'
import { Catalog } from './catalog'
import { Notices, type Notice } from './notices'
import { ENSEMBLE_OAUTH, OAUTH_PORTS } from './oauth-app'
import { guardPreview, servePreview } from './preview'
import { KeychainSecrets } from './secrets'
import { Setups } from './setups'

const here = fileURLToPath(new URL('.', import.meta.url))
const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
let window: BrowserWindow | null = null
registerAppScheme()

/** Tells the window to reload something. Bursts are joined into one message. */
const waiting = new Set<string>()
function changed(what: string): void {
  if (waiting.has(what)) return
  waiting.add(what)
  setTimeout(() => {
    waiting.delete(what)
    if (window && !window.isDestroyed()) window.webContents.send(CHANGED, what)
    lookForNotices(what)
  }, 80)
}
let lookForNotices: (what: string) => void = () => {}

/** Passes on what an agent is writing. Words come faster than anyone can read, so only the latest state is sent. */
const typed = new Map<string, string>()
function typing(key: string, text: string): void {
  if (typed.size === 0) {
    setTimeout(() => {
      if (window && !window.isDestroyed()) for (const [k, t] of typed) window.webContents.send(TYPING, k, t)
      typed.clear()
    }, 60)
  }
  typed.set(key, text)
}

function showWindow(): void {
  if (!window) return createWindow()
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

/** Notifications on screen. Without a reference, a click on one would get lost. */
const shown = new Set<Notification>()
/** `log`: in tests, a file that takes the notices instead of the computer's own notifications. */
function notify(notice: Notice, log: string | undefined): void {
  if (log) return appendFileSync(log, `${JSON.stringify(notice)}\n`)
  if (window?.isFocused()) return
  if (process.platform === 'darwin') app.dock?.bounce()
  else window?.flashFrame(true)
  if (!Notification.isSupported()) return
  const notification = new Notification({ title: notice.title, body: notice.body })
  shown.add(notification)
  notification.on('click', () => {
    showWindow()
    window?.webContents.send(GO, notice.place)
    shown.delete(notification)
  })
  notification.on('close', () => shown.delete(notification))
  // On macOS this happens when the app is not signed. The dock icon has bounced already.
  notification.on('failed', (_, error) => { console.error('Notification failed', error); shown.delete(notification) })
  notification.show()
}

interface Parts {
  store: ProjectStore; runner: TaskRunner; chats: Chats; setups: Setups; catalog: Catalog; connectors: Connectors
  results: Results; attachments: Attachments; notifying: { on: boolean; save: (on: boolean) => void }
}

function createApi({ store, runner, chats, setups, catalog, connectors, results, attachments, notifying }: Parts): EnsembleApi {
  return {
    listProjects: async () => store.list().map((p) => {
      const team = runner.team(p.id)
      const asks = team.questions.length > 0 || team.tasks.some((t) => t.waitsFor === 'user' || t.waitsFor === 'answer')
      const working = team.agents.some((a) => a.status === 'working')
      return { ...p, state: asks ? 'asks' as const : working ? 'working' as const : null }
    }),
    openProject: async (id) => store.open(id),
    createProject: (input) => store.create(input),
    openFolder: (input) => store.openFolder(input),
    updateProject: async (id, change) => {
      const project = store.update(id, change)
      runner.startWaiting() // The new level may no longer need the user's OK.
      return project
    },
    forgetProject: async (id) => {
      for (const chat of chats.list().filter((c) => c.projectId === id)) await chats.remove(chat.id)
      await runner.forget(id)
    },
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
    },
    getTeam: async (id) => runner.team(id),
    addAgent: async (input) => {
      await setups.requireReady(input.adapter)
      runner.addAgent(input)
    },
    removeAgent: (id) => runner.removeAgent(id),
    startTask: async (input) => {
      await setups.requireReady(runner.adapterOf(input))
      return runner.startTask(input)
    },
    continueTask: async (id) => {
      await setups.requireReady(runner.adapterOf({ taskId: id }))
      await runner.continueTask(id)
    },
    stopTask: async (id) => runner.stopTask(id),
    cancelTask: async (id) => runner.cancelTask(id),
    answerQuestion: async (id, answer) => runner.answerQuestion(id, answer),
    getResult: (projectId, requestId) => results.of(projectId, requestId),
    getDiff: (projectId, requestId, file) => results.diff(projectId, requestId, file),
    getText: (projectId, file) => results.text(projectId, file),
    revealFile: async (projectId, file) => {
      const path = results.find(projectId, file)
      if (!path) throw new UserError('This file is no longer in the project folder.')
      shell.showItemInFolder(path)
    },
    addAttachment: (name, data) => attachments.add(name, new Uint8Array(data)),
    removeAttachment: (id) => attachments.remove(id),
    getNotify: async () => notifying.on,
    setNotify: async (on) => { notifying.on = on; notifying.save(on) },
    goBack: async (projectId, checkpointId) => {
      await runner.goBack(projectId, checkpointId)
      return store.get(projectId)
    },
    getSetups: (recheck) => setups.list(recheck),
    installAgent: (id) => setups.install(id),
    connectAgent: (id) => setups.connect(id),
    chooseModel: (id, model) => setups.chooseModel(id, model),
    signIn: (id) => setups.signIn(id),
    reopenSignIn: (id) => setups.reopenSignIn(id),
    cancelSignIn: async (id) => setups.cancelSignIn(id),
    getCatalog: (refresh) => catalog.list(refresh),
    installFromCatalog: async (id) => {
      const done = catalog.install(id)
      changed('catalog')
      await done.finally(() => changed('catalog'))
    },
    getEstimates: async () => runner.estimate(),
    getConnectors: async () => connectors.list(),
    setConnectorKey: (id, key) => connectors.setKey(id, key),
    removeConnectorKey: (id) => connectors.removeKey(id),
    setConnectorAsk: async (id, ask) => connectors.setAsk(id, ask),
    signInConnector: (id) => connectors.signIn(id),
    cancelConnectorSignIn: async (id) => connectors.cancelSignIn(id),
    signOutConnector: (id) => connectors.signOut(id),
    installConnectorProgram: async (id) => {
      const script = connectors.installerOf(id)
      if (!script || process.platform === 'win32') throw new UserError('Install it from its website, then try again.')
      const result = await capture('/bin/bash', ['-c', `set -o pipefail; ${script}`], 600_000)
      if (result.code !== 0) {
        console.error('Installer failed', result.stderr.slice(-500))
        throw new UserError('It could not be installed. Check your internet connection and try again.')
      }
    },
    openLink: async (url) => {
      if (!/^https:\/\/[^\s]+$/.test(url)) throw new UserError('This link cannot be opened.')
      await shell.openExternal(url)
    },
    listChats: async () => chats.list(),
    getChat: async (id) => chats.get(id),
    getProjectChat: async (id) => chats.ofProject(id),
    newChat: (input) => chats.create(input),
    sendChat: async (input) => chats.send(input),
    chooseChatAgents: async (id, adapters) => chats.choose(id, adapters),
    stopChat: async (id) => chats.stop(id),
    removeChat: (id) => chats.remove(id)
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

/** The computer must not fall asleep in the middle of a task. */
let blocker: number | null = null
function keepAwake(on: boolean): void {
  if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension')
  if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null }
}

/** Asks before quitting during a task, then saves the work before the app ends. */
function quitSafely(runner: TaskRunner, chats: Chats, setups: Setups, connectors: Connectors, close: () => void): void {
  let state: 'open' | 'closing' | 'closed' = 'open'
  app.on('before-quit', (event) => {
    if (state === 'closed') return
    event.preventDefault()
    if (state === 'closing') return
    state = 'closing'
    void (async () => {
      if (runner.busy) {
        const { response } = await dialog.showMessageBox({
          type: 'question',
          message: 'An agent is still working. Quit anyway?',
          detail: 'The work so far is kept. You can continue the task next time.',
          buttons: ['Quit', 'Keep working'],
          defaultId: 1,
          cancelId: 1
        })
        if (response === 1) { state = 'open'; return }
      }
      lookForNotices = () => {} // Work that is stopped now was stopped by the user.
      setups.cancelAll()
      await Promise.all([runner.shutdown(), chats.shutdown()])
      await Promise.all([connectors.close(), setups.close()])
      state = 'closed'
      // Not right away: a quit requested while this event is still running is lost.
      setImmediate(() => app.quit())
    })()
  })
  // Only now are all windows gone, so nothing can still ask for data.
  app.on('will-quit', close)
}

/** In tests, a stand-in for the ElevenLabs server, run by Electron's own Node. */
function connectorPresets(fake: string | undefined, fakeHosted: string | undefined): ConnectorPreset[] {
  let preset = ELEVENLABS
  if (fake) preset = { ...preset, program: { name: 'electron-as-node', url: '' }, args: [fake], env: { ...preset.env, ELECTRON_RUN_AS_NODE: '1' } }
  if (fakeHosted) preset = { ...preset, hosted: { ...preset.hosted!, url: fakeHosted, fileHosts: ['127.0.0.1'] } }
  return [preset]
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
      nodeIntegration: false,
      // A previewed page could show one message after another. This adds a way to stop them.
      safeDialogs: true
    }
  })
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => { window = null })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  guardPreview(window.webContents)
  void (devUrl ? window.loadURL(devUrl) : window.loadURL(`${APP_ORIGIN}/index.html`))
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showWindow)
  // Windows shows notifications only for an app it can tell apart. The same id as in electron-builder.yml.
  if (process.platform === 'win32') app.setAppUserModelId('org.ensemble.desktop')

  void app.whenReady().then(() => {
    serveApp(join(here, '../renderer'))
    const dataDir = app.getPath('userData')
    mkdirSync(dataDir, { recursive: true })
    try {
      const db = openDatabase(join(dataDir, 'ensemble.db'))
      const store = new ProjectStore(db)
      // Tests can point to stand-in programs and services. Never in the packaged app.
      const test = (name: string) => (app.isPackaged ? undefined : process.env[name])
      const adapters = createAdapters(test('ENSEMBLE_FAKE_AGENTS'))
      const catalog = new Catalog({
        dataDir, ...(test('ENSEMBLE_REGISTRY_URL') ? { url: test('ENSEMBLE_REGISTRY_URL') } : {}),
        isTaken: (id) => adapters.some((a) => a.id === id),
        onInstalled: (adapter) => { adapters.push(adapter); setups.add(adapter) }
      })
      adapters.push(...catalogAdapters(catalog.agentsDir, adapters.map((a) => a.id)))
      const setups = new Setups(adapters, () => changed('setup'), {
        read: (id) => readSetting(db, `model:${id}`), save: (id, model) => saveSetting(db, `model:${id}`, model)
      })
      const connectors = new Connectors({
        db, secrets: new KeychainSecrets(join(dataDir, 'keys.json')),
        presets: connectorPresets(test('ENSEMBLE_FAKE_CONNECTOR'), test('ENSEMBLE_FAKE_HOSTED')),
        findProgram: (name) => (name === 'electron-as-node' ? process.execPath : findProgram(name)),
        oauth: test('ENSEMBLE_TEST_CLIENT_ID') ? { metadataUrl: test('ENSEMBLE_TEST_CLIENT_ID')!, ports: OAUTH_PORTS } : ENSEMBLE_OAUTH,
        openUrl: (url) => { void shell.openExternal(url.href) },
        onChange: () => changed('connectors')
      })
      const attachments = new Attachments(db, join(dataDir, 'attachments'))
      const results = new Results(db, store)
      servePreview((host, path) => (host === 'attachments' ? attachments.find(path.slice(1)) : results.find(host, path)))
      const runner = new TaskRunner({
        db, projects: store, adapters, connectors, attachments, onTyping: (agentId, text) => typing(agentKey(agentId), text),
        worktreeRoot: join(dataDir, 'worktrees'),
        onChange: (projectId) => { changed(projectId); keepAwake(runner.busy || chats.busy) }
      })
      const chats = new Chats({
        db, projects: store, adapters, attachments, onTyping: (id, text) => typing(answerKey(id), text), chatRoot: join(dataDir, 'chats'),
        isReady: (adapter) => setups.requireReady(adapter.id).then(() => true, () => false),
        onChange: (id) => { changed(id); keepAwake(runner.busy || chats.busy) }
      })
      const notifying = { on: readSetting(db, 'notify') !== 'off', save: (on: boolean) => saveSetting(db, 'notify', on ? 'on' : 'off') }
      const notices = new Notices((notice) => { if (notifying.on) notify(notice, test('ENSEMBLE_NOTICES')) })
      lookForNotices = (what) => {
        const project = store.list().find((p) => p.id === what)
        if (project) return notices.project(project, runner.team(what))
        if (!chats.list().some((c) => c.id === what)) return
        const chat = chats.get(what)
        const title = chat.projectId ? store.get(chat.projectId).name : chat.title
        notices.chat(chat, title, (id) => adapters.find((a) => a.id === id)?.name ?? id)
      }
      registerApi(createApi({ store, runner, chats, setups, catalog, connectors, results, attachments, notifying }))
      quitSafely(runner, chats, setups, connectors, () => db.close())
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
