import type { Checkpoint, ProjectDetail } from '@ensemble/core/types'
import { useState } from 'react'
import { api, messageOf } from './api'
import { ApprovalPicker } from './ApprovalPicker'
import { Dialog } from './Dialog'
import { TeamPanel } from './TeamPanel'

interface Props {
  project: ProjectDetail
  onChange: (project: ProjectDetail) => void
  onError: (message: string) => void
  onForgotten: () => void
}

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function Board({ project, onChange, onError, onForgotten }: Props) {
  const [goal, setGoal] = useState(project.goal)
  const [forgetting, setForgetting] = useState(false)
  const [returning, setReturning] = useState<Checkpoint | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (work: () => Promise<void>) => {
    try { await work() } catch (e) { onError(messageOf(e)) }
  }
  const save = (change: Parameters<typeof api.updateProject>[1]) =>
    run(async () => onChange(await api.updateProject(project.id, change)))
  const goBack = async () => {
    setBusy(true)
    await run(async () => onChange(await api.goBack(project.id, returning!.id)))
    setReturning(null)
    setBusy(false)
  }
  const goalChanged = goal.trim() !== project.goal

  return (
    <div className="board">
      <header>
        <h2>{project.name}</h2>
        <p className="path">{project.path}</p>
        <div className="row actions">
          {!project.missing && <button className="quiet" onClick={() => run(() => api.revealProject(project.id))}>Show folder</button>}
          <button className="quiet" onClick={() => setForgetting(true)}>Remove from list</button>
        </div>
        {project.missing && (
          <p className="error">This folder was moved or deleted. Put it back, or use “Open folder…” to open it from its new place.</p>
        )}
      </header>

      <section className="goal">
        <label className="field">
          <span>Goal</span>
          <textarea rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="What should the team make?" />
        </label>
        {goalChanged && (
          <div className="row">
            <button className="primary" onClick={() => save({ goal })}>Save goal</button>
            <button onClick={() => setGoal(project.goal)}>Undo</button>
          </div>
        )}
      </section>

      <ApprovalPicker value={project.approvalLevel} onChange={(approvalLevel) => save({ approvalLevel })} />

      <TeamPanel project={project} onError={onError} onMerged={onChange}>
        <section>
          <h3>Checkpoints</h3>
          <ol className="timeline">
            {project.checkpoints.map((c, i) => (
              <li key={c.id}>
                <span>{c.label}</span>
                <time dateTime={new Date(c.createdAt).toISOString()}>{when.format(c.createdAt)}</time>
                {i > 0 && !project.missing && <button className="quiet" aria-label={`Go back to “${c.label}”`} onClick={() => setReturning(c)}>Go back to here</button>}
              </li>
            ))}
          </ol>
        </section>
      </TeamPanel>

      {returning && (
        <Dialog title={`Go back to “${returning.label}”?`} confirm="Go back" busy={busy} onConfirm={goBack} onCancel={() => setReturning(null)}>
          <p>The project folder will look like it did on {when.format(returning.createdAt)}.</p>
          <p>Nothing is lost: all checkpoints stay in the list, so you can return to a later one the same way. Changes of your own are saved as a checkpoint first.</p>
        </Dialog>
      )}

      {forgetting && (
        <Dialog
          title={`Remove “${project.name}” from the list?`}
          confirm="Remove from list"
          onConfirm={() => run(async () => { await api.forgetProject(project.id); onForgotten() })}
          onCancel={() => setForgetting(false)}
        >
          <p>The folder and all its files stay on your computer. Its goal and checkpoint list in Ensemble are removed.</p>
        </Dialog>
      )}
    </div>
  )
}
