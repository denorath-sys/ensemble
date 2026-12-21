import { useState, type FormEvent } from 'react'
import type { AgentSetup } from '../../api'
import { api } from './api'

const MANAGER = 'Manager'
const ROLES = ['Coder', 'Designer', 'Writer', 'Tester', 'Reviewer']

interface Props {
  projectId: string
  /** Agents that are connected. */
  choices: AgentSetup[]
  /** Roles already in the team. */
  taken: string[]
  hasManager: boolean
  run: (work: () => Promise<void>) => Promise<void>
  onDone: () => void
}

export function AddAgent({ projectId, choices, taken, hasManager, run, onDone }: Props) {
  const [adapter, setAdapter] = useState('')
  const [role, setRole] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const free = [...ROLES, ...(hasManager ? [] : [MANAGER])].filter((r) => !taken.some((t) => t.toLowerCase() === r.toLowerCase()))
  const chosen = choices.some((c) => c.id === adapter) ? adapter : choices[0]!.id
  const name = role ?? free[0] ?? ''
  const manager = !hasManager && name.trim().toLowerCase() === MANAGER.toLowerCase()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    void run(async () => {
      await api.addAgent({ projectId, adapter: chosen, role: name, manager })
      setRole(null)
    }).finally(() => setBusy(false))
  }

  return (
    <form className="add-form" onSubmit={submit} aria-label="Add someone to the team">
      <label htmlFor="adapter">Agent</label>
      <select id="adapter" value={chosen} onChange={(e) => setAdapter(e.target.value)}>
        {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <label htmlFor="role">Role</label>
      <input id="role" list="roles" value={name} maxLength={40} onChange={(e) => setRole(e.target.value)} />
      <datalist id="roles">{free.map((r) => <option key={r} value={r} />)}</datalist>
      {manager && <p className="hint">Splits up what you ask for, gives each part to the right agent, and checks the result.</p>}
      <div className="row">
        <button className="primary" disabled={busy || !name.trim()}>Add to team</button>
        <button type="button" className="quiet" onClick={onDone}>Done</button>
      </div>
    </form>
  )
}
