import type { ApprovalLevel, ProjectDetail } from '@ensemble/core/types'
import { useEffect, useState, type FormEvent } from 'react'
import { api, messageOf } from './api'
import { ApprovalPicker } from './ApprovalPicker'

export function NewProject({ onCreated, onCancel }: { onCreated: (p: ProjectDetail) => void; onCancel: () => void }) {
  const [name, setName] = useState('')
  const [goal, setGoal] = useState('')
  const [parentDir, setParentDir] = useState('')
  const [approvalLevel, setApprovalLevel] = useState<ApprovalLevel>('big_decisions')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { api.defaultParentDir().then(setParentDir, (e) => setError(messageOf(e))) }, [])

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
    <form className="new-project" onSubmit={submit}>
      <h2>New project</h2>
      <label className="field">
        <span>Name</span>
        <input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>What do you want to make?</span>
        <textarea rows={4} value={goal} onChange={(e) => setGoal(e.target.value)}
          placeholder="A calm puzzle game for phones where you guide ships into a harbour" />
      </label>
      <div className="field">
        <span id="location-label">Location</span>
        <div className="row">
          <output className="path" aria-labelledby="location-label">{parentDir}</output>
          <button type="button" onClick={choose}>Change…</button>
        </div>
        <span className="hint">A new folder with the project’s name is created here.</span>
      </div>
      <ApprovalPicker value={approvalLevel} onChange={setApprovalLevel} />
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="primary" disabled={busy || !name.trim() || !parentDir}>Create project</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}
