import type { ChatSummary, ProjectDetail } from '@ensemble/core/types'
import { useCallback, useEffect, useState } from 'react'
import type { AgentSetup, ProjectItem } from '../../api'
import { AgentsPage, type AgentsTab } from './AgentsPage'
import { api, messageOf, onChange, onGo } from './api'
import { ChatView } from './ChatView'
import { Dialog } from './Dialog'
import { Home } from './Home'
import { ProjectView } from './ProjectView'
import { SettingsPage, useTheme } from './SettingsPage'

type View =
  | { name: 'home'; goal?: string }
  | { name: 'project'; project: ProjectDetail }
  | { name: 'chat'; chatId: string | null }
  | { name: 'agents'; tab: AgentsTab }
  | { name: 'settings' }

export function App() {
  const [projects, setProjects] = useState<ProjectItem[] | null>(null)
  const [chats, setChats] = useState<ChatSummary[]>([])
  const [setups, setSetups] = useState<AgentSetup[] | null>(null)
  const [view, setView] = useState<View>({ name: 'home' })
  const [error, setError] = useState<string | null>(null)
  const [needsInit, setNeedsInit] = useState<{ path: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  useTheme()

  const loadLists = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([api.listProjects(), api.listChats()])
      setProjects(p)
      setChats(c)
    } catch (e) {
      setProjects((old) => old ?? [])
      setError(messageOf(e))
    }
  }, [])
  const loadSetups = useCallback(async (recheck: boolean) => {
    try { setSetups(await api.getSetups(recheck)) } catch (e) { setError(messageOf(e)) }
  }, [])

  // Also on focus, so a folder moved in Finder shows as missing.
  useEffect(() => {
    void loadLists()
    void loadSetups(true)
    window.addEventListener('focus', loadLists)
    const off = onChange((what) => {
      if (what === 'setup') void loadSetups(false)
      else if (what !== 'connectors' && what !== 'catalog') void loadLists()
    })
    return () => { window.removeEventListener('focus', loadLists); off() }
  }, [loadLists, loadSetups])

  // The user clicked a notification.
  useEffect(() => onGo((place) => {
    setError(null)
    if ('chatId' in place) setView({ name: 'chat', chatId: place.chatId })
    else void api.openProject(place.projectId).then((project) => setView({ name: 'project', project }), (e) => setError(messageOf(e)))
  }), [])

  const go = (next: View) => { setError(null); setView(next) }
  const show = (project: ProjectDetail) => {
    setView({ name: 'project', project })
    void loadLists()
  }
  const attempt = async (work: () => Promise<void>) => {
    setError(null)
    setBusy(true)
    try { await work() } catch (e) { setError(messageOf(e)) } finally { setBusy(false) }
  }
  const openFolder = (path: string, allowInit: boolean) => attempt(async () => {
    const result = await api.openFolder({ path, allowInit })
    if (result.status === 'needs_init') return setNeedsInit(result)
    setNeedsInit(null)
    show(result.project)
  })
  const pickFolder = () => attempt(async () => {
    const path = await api.chooseFolder('Choose a project folder')
    if (path) await openFolder(path, false)
  })

  const current = view.name === 'project' ? view.project.id : view.name === 'chat' ? view.chatId : null
  const ownChats = chats.filter((c) => !c.projectId)

  return (
    <div className="app">
      <nav className="sidebar" aria-label="Projects and chats">
        <div className="brand"><Logo />Ensemble</div>
        <button className="new" aria-current={view.name === 'home' ? 'page' : undefined} onClick={() => go({ name: 'home' })}>
          <span className="plus" aria-hidden="true">+</span>New project
        </button>
        <button className="new" aria-current={view.name === 'chat' && !view.chatId ? 'page' : undefined} onClick={() => go({ name: 'chat', chatId: null })}>
          <span className="plus" aria-hidden="true">+</span>New chat
        </button>

        <div className="side-label">
          <span>Projects</span>
          <button className="quiet" onClick={pickFolder} disabled={busy}>Open folder…</button>
        </div>
        {projects?.length === 0 && <p className="hint" style={{ padding: '0 10px' }}>None yet.</p>}
        {projects?.map((p) => (
          <button key={p.id} className="item" aria-current={p.id === current ? 'page' : undefined}
            onClick={() => attempt(async () => show(await api.openProject(p.id)))}>
            <span className="item-name">{p.name}</span>
            {p.missing ? <span className="item-note">Folder not found</span>
              : p.state && <span className={`dot ${p.state}`} title={p.state === 'asks' ? 'Waiting for you' : 'Working'}
                aria-label={p.state === 'asks' ? 'waiting for you' : 'working'} />}
          </button>
        ))}

        {ownChats.length > 0 && <div className="side-label"><span>Chats</span></div>}
        {ownChats.map((c) => (
          <button key={c.id} className="item" aria-current={c.id === current ? 'page' : undefined} onClick={() => go({ name: 'chat', chatId: c.id })}>
            <span className="item-name">{c.title}</span>
            {c.working && <span className="dot working" aria-label="answering" />}
          </button>
        ))}

        <div className="side-foot">
          <button className="item" aria-current={view.name === 'agents' ? 'page' : undefined} onClick={() => go({ name: 'agents', tab: 'connected' })}>Agents</button>
          <button className="item" aria-current={view.name === 'settings' ? 'page' : undefined} onClick={() => go({ name: 'settings' })}>Settings</button>
        </div>
      </nav>

      <main className="main">
        {error && (
          <div className="error banner" role="alert">
            <span>{error}</span>
            <button className="quiet" onClick={() => setError(null)}>Dismiss</button>
          </div>
        )}
        {view.name === 'home' && (
          <Home key={view.goal ?? ''} goal={view.goal ?? ''} setups={setups ?? []} onCreated={show} onOpenFolder={pickFolder}
            onAgents={() => go({ name: 'agents', tab: 'connected' })} />
        )}
        {view.name === 'project' && (
          <ProjectView key={view.project.id} project={view.project} setups={setups ?? []} onChange={show} onError={setError}
            onAgents={() => go({ name: 'agents', tab: 'connected' })}
            onForgotten={() => { go({ name: 'home' }); void loadLists() }} />
        )}
        {view.name === 'chat' && (
          <ChatView key={view.chatId ?? 'new'} chatId={view.chatId} setups={setups ?? []} onError={setError}
            onCreated={(id) => { setView({ name: 'chat', chatId: id }); void loadLists() }}
            onMakeProject={(goal) => go({ name: 'home', goal })}
            onRemoved={() => { go({ name: 'chat', chatId: null }); void loadLists() }}
            onAgents={() => go({ name: 'agents', tab: 'connected' })} />
        )}
        {view.name === 'agents' && (
          <AgentsPage tab={view.tab} onTab={(tab) => setView({ name: 'agents', tab })} setups={setups} onError={setError} />
        )}
        {view.name === 'settings' && <SettingsPage />}
      </main>

      {needsInit && (
        <Dialog
          title={`Start checkpoints in “${needsInit.name}”?`}
          confirm="Start checkpoints"
          busy={busy}
          onConfirm={() => openFolder(needsInit.path, true)}
          onCancel={() => setNeedsInit(null)}
        >
          <p>This folder has no version history yet. Ensemble needs it so you can go back to an earlier state.</p>
          <p>Your files stay where they are. A hidden “.git” folder is added, and files that usually hold passwords or keys are left out.</p>
        </Dialog>
      )}
    </div>
  )
}

/** Two lights that meet and shine brighter together: the app's icon, small. */
function Logo(): React.JSX.Element {
  return (
    <svg className="logo" viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <clipPath id="logo-left"><circle cx="9.6" cy="12" r="5" /></clipPath>
        <radialGradient id="logo-core"><stop offset="0" stopColor="#fff" /><stop offset="1" stopColor="#c9fbe8" stopOpacity="0" /></radialGradient>
      </defs>
      <rect width="24" height="24" rx="7" fill="var(--accent)" />
      <circle cx="9.6" cy="12" r="5" fill="#fff" fillOpacity="0.55" />
      <circle cx="14.4" cy="12" r="5" fill="#fff" fillOpacity="0.35" />
      <circle cx="14.4" cy="12" r="5" fill="#fff" clipPath="url(#logo-left)" />
      <circle cx="12" cy="12" r="2.4" fill="url(#logo-core)" />
    </svg>
  )
}
