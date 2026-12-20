import type { Task, TaskStatus } from '@ensemble/core/types'
import { api } from './api'

interface Props {
  tasks: Task[]
  /** The agent of this task is connected and free. */
  canStart: (task: Task) => boolean
  run: (work: () => Promise<void>) => Promise<void>
}

const STATUS: Record<TaskStatus, string> = {
  todo: 'Waiting', in_progress: 'In progress', in_review: 'Next: checking the result', done: 'Done', blocked: 'Not finished', cancelled: 'Cancelled'
}

/** Each request with the tasks that came out of it. Newest request first, its tasks in order. */
export function Tasks({ tasks, canStart, run }: Props) {
  if (tasks.length === 0) return <p className="empty">No tasks yet.</p>
  const requests = tasks.filter((t) => t.requestId === t.id)
  const parts = (id: string) => tasks.filter((t) => t.requestId === id && t.id !== id).reverse()
  return (
    <ul className="tasks">
      {requests.flatMap((r) => [r, ...parts(r.id)]).map((t) => <TaskView key={t.id} task={t} latest={t === requests[0]} canStart={canStart(t)} run={run} />)}
    </ul>
  )
}

function TaskView({ task, latest, canStart, run }: { task: Task; latest: boolean; canStart: boolean; run: Props['run'] }) {
  const part = task.requestId !== task.id
  const tone = task.waitsFor === 'answer' || task.waitsFor === 'user' ? 'asks'
    : task.status === 'in_progress' || task.waitsFor === 'team' ? 'working' : task.status === 'blocked' ? 'error-text' : ''
  return (
    <li className={part ? 'part' : undefined}>
      <strong>{task.title}</strong>
      <span className="hint">{task.agentRole}{task.from && `, from the ${task.from}`}</span>
      <span className={`status ${tone}`}>{statusOf(task)}</span>
      {task.result && (task.status === 'done' && !latest
        ? <details className="result"><summary>What was done</summary>{task.result}</details>
        : <span className="result">{task.result}</span>)}
      {(task.status === 'in_progress' || task.waitsFor === 'team') && (
        <button onClick={() => run(() => api.stopTask(task.id))}>{task.waitsFor === 'team' ? 'Stop all' : 'Stop'}</button>
      )}
      {(task.status === 'todo' || task.canContinue) && (
        <span className="row">
          <button disabled={!canStart} onClick={() => run(() => api.continueTask(task.id))}>{task.status === 'todo' ? 'Start now' : 'Continue'}</button>
          {task.status !== 'in_review' && <button className="quiet" onClick={() => run(() => api.cancelTask(task.id))}>Cancel task</button>}
        </span>
      )}
    </li>
  )
}

function statusOf(task: Task): string {
  switch (task.waitsFor) {
    case 'previous': return task.after ? `Starts after “${task.after}”` : `Starts after the ${task.from}’s task is done`
    case 'user': return 'Waiting for your OK'
    case 'answer': return 'Waiting for your answer'
    case 'agent': return task.status === 'in_review' ? STATUS.in_review : 'Next in line'
    case 'team': return 'The team is working on it'
    default: return STATUS[task.status]
  }
}
