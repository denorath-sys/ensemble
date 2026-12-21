import type { ProjectDetail, ProjectSummary } from '@ensemble/core/types'
import { useCallback, useEffect, useState } from 'react'
import { api, messageOf } from './api'
import { Board } from './Board'
import { Catalog } from './Catalog'
import { Connectors } from './Connectors'
import { Dialog } from './Dialog'
import { NewProject } from './NewProject'

type View = { name: 'home' } | { name: 'new' } | { name: 'catalog' } | { name: 'connectors' } | { name: 'project'; project: ProjectDetail }

export function App() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  const [view, setView] = useState<View>({ name: 'home' })
  const [error, setError] = useState<string | null>(null)
  const [needsInit, setNeedsInit] = useState<{ path: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setProjects(await api.listProjects())
    } catch (e) {
      setProjects((old) => old ?? [])
      setError(messageOf(e))
    }
  }, [])

  // Also on focus, so a folder moved in Finder shows as missing.
  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])

  const show = (project: ProjectDetail) => {
    setView({ name: 'project', project })
    void refresh()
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

  const startNew = () => { setError(null); setView({ name: 'new' }) }
  const currentId = view.name === 'project' ? view.project.id : null

  return (
    <div className="app">
      <nav className="sidebar" aria-label="Projects">
        <h1 className="wordmark">Ensemble</h1>
        <div className="sidebar-actions">
          <button className="primary" onClick={startNew}>New project</button>
          <button onClick={pickFolder} disabled={busy}>Open folder…</button>
        </div>
        {projects && projects.length > 0 && (
          <ul className="project-list">
            {projects.map((p) => (
              <li key={p.id}>
                <button
                  className="project-item"
                  aria-current={p.id === currentId ? 'page' : undefined}
                  onClick={() => attempt(async () => show(await api.openProject(p.id)))}
                >
                  <span className="project-name">{p.name}</span>
                  <span className={p.missing ? 'project-note missing' : 'project-note'}>
                    {p.missing ? 'Folder not found' : p.goal || 'No goal yet'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="sidebar-actions sidebar-foot">
          <button className="quiet" aria-current={view.name === 'catalog' ? 'page' : undefined} onClick={() => { setError(null); setView({ name: 'catalog' }) }}>Agent catalogue</button>
          <button className="quiet" aria-current={view.name === 'connectors' ? 'page' : undefined} onClick={() => { setError(null); setView({ name: 'connectors' }) }}>Paid tools</button>
        </div>
      </nav>

      <main>
        {error && (
          <div className="error" role="alert">
            <span>{error}</span>
            <button className="quiet" onClick={() => setError(null)}>Dismiss</button>
          </div>
        )}
        {view.name === 'home' && projects && <Home empty={projects.length === 0} onNew={startNew} />}
        {view.name === 'catalog' && <Catalog onError={setError} />}
        {view.name === 'connectors' && <Connectors onError={setError} />}
        {view.name === 'new' && <NewProject onCreated={show} onCancel={() => setView({ name: 'home' })} />}
        {view.name === 'project' && (
          <Board
            key={view.project.id}
            project={view.project}
            onChange={show}
            onError={setError}
            onForgotten={() => { setView({ name: 'home' }); void refresh() }}
          />
        )}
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

function Home({ empty, onNew }: { empty: boolean; onNew: () => void }) {
  return (
    <section className="home">
      <h2>{empty ? 'Start your first project' : 'Pick a project, or start a new one'}</h2>
      <p>Describe a game or an app. Ensemble keeps the folder, its goal and its checkpoints together, ready for a team of agents.</p>
      {empty && <button className="primary large" onClick={onNew}>New project</button>}
    </section>
  )
}
