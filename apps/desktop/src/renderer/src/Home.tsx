import type { ApprovalLevel, ProjectDetail } from '@ensemble/core/types'
import { useEffect, useState, type FormEvent } from 'react'
import type { AgentSetup } from '../../api'
import { api, messageOf } from './api'
import { ApprovalPicker } from './ApprovalPicker'
import { Avatar } from './Avatar'
import { suggestTeam } from './suggestTeam'

interface Props {
  /** Filled in when a chat becomes a project. */
  goal: string
  setups: AgentSetup[]
  onCreated: (project: ProjectDetail) => void
  onOpenFolder: () => void
  onAgents: () => void
}

/** The start screen: describe what to make, and a project folder is made for it. */
export function Home({ goal: firstGoal, setups, onCreated, onOpenFolder, onAgents }: Props) {
  const [goal, setGoal] = useState(firstGoal)
  const [name, setName] = useState('')
  const [parentDir, setParentDir] = useState('')
  const [approvalLevel, setApprovalLevel] = useState<ApprovalLevel>('big_decisions')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { api.defaultParentDir().then(setParentDir, (e) => setError(messageOf(e))) }, [])

  const connected = setups.filter((s) => s.installed && s.signedIn && !s.busy)
  const team = suggestTeam(connected.map((s) => s.id))
  const nameOf = (id: string) => setups.find((s) => s.id === id)?.name ?? id

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setBusy(true)
    try {
      onCreated(await api.createProject({ name, goal, parentDir, approvalLevel }))
    } catch (e) {
      setError(messageOf(e))
      setBusy(false)
    }
  }
  const choose = async () => {
    try {
      const dir = await api.chooseFolder('Where should the project folder go?')
      if (dir) setParentDir(dir)
    } catch (e) {
      setError(messageOf(e))
    }
  }

  return (
    <section className="home">
      <h1>What shall the team make?</h1>
      <form onSubmit={submit}>
        <div className="box">
          <textarea aria-label="What do you want to make?" autoFocus rows={3} value={goal} onChange={(e) => setGoal(e.target.value)}
            placeholder="A calm puzzle game for phones where you guide ships into a harbour" />
          <div className="name-line">
            <label htmlFor="project-name">Name</label>
            <input id="project-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Harbour Lights" />
          </div>
          <div className="bar">
            <div className="to">
              <span>In</span>
              <span className="path" title={parentDir}>{parentDir}</span>
              <button type="button" className="quiet" onClick={choose}>Change…</button>
            </div>
            <button className="primary" disabled={busy || !name.trim() || !parentDir}>Create project</button>
          </div>
        </div>
        <p className="hint">A new folder with the project’s name is made there, with checkpoints so you can always go back.</p>

        <div className="team-line">
          {team.length > 0 ? (
            <>
              <span className="row">
                <span className="faces">{team.map((m) => <Avatar key={m.role} name={m.role} small />)}</span>
                <span>Suggested team: {team.map((m) => `${m.role} (${nameOf(m.adapter)})`).join(', ')}</span>
              </span>
              <span>You choose it in the project.</span>
            </>
          ) : (
            <span>No agent is connected yet. <button type="button" className="quiet link" onClick={onAgents}>Connect one on the Agents page</button></span>
          )}
        </div>

        <ApprovalPicker value={approvalLevel} onChange={setApprovalLevel} />
        {error && <p className="error" role="alert">{error}</p>}
      </form>
      <button className="quiet" onClick={onOpenFolder}>Or open a folder you already have…</button>
    </section>
  )
}
