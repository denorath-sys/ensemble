import type { AgentEvent } from '@ensemble/adapters/types'
import type { Activity, AgentCard, ChatMessage, Task, TaskStatus } from '@ensemble/core/types'
import { useEffect, useRef } from 'react'
import { agentKey, answerKey } from '../../api'
import { api } from './api'
import { AttachedFiles } from './Attach'
import { Avatar } from './Avatar'
import { Text } from './Text'
import { useTyping } from './typing'

type Run = (work: () => Promise<void>) => Promise<void>

const STATUS: Record<TaskStatus, string> = {
  todo: 'Waiting', in_progress: 'Working…', in_review: 'Next: checking the result', done: 'Done', blocked: 'Not finished', cancelled: 'Cancelled'
}

/** Scrolls to the newest entry, unless the user has scrolled up to read. */
export function useFollow(key: unknown) {
  const ref = useRef<HTMLElement>(null)
  const first = useRef(true)
  const near = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (first.current || near.current) el.scrollTo({ top: el.scrollHeight })
    // Until there is enough to scroll, the next content still counts as the first.
    if (el.scrollHeight > el.clientHeight) first.current = false
  }, [key])
  // A message that is being written grows between two entries.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const look = () => { near.current = el.scrollHeight - el.scrollTop - el.clientHeight < 160 }
    const grown = new ResizeObserver(() => { if (near.current) el.scrollTo({ top: el.scrollHeight }) })
    el.addEventListener('scroll', look, { passive: true })
    for (const child of el.children) grown.observe(child)
    return () => { el.removeEventListener('scroll', look); grown.disconnect() }
  }, [])
  return ref
}

/** What the user asked, and what the agent and the team made of it. */
export function RequestBlock({ request, parts, agents, programOf, canStart, onSee, run }: {
  request: Task
  parts: Task[]
  agents: AgentCard[]
  programOf: (agentId: string) => string
  canStart: (task: Task) => boolean
  /** Shows what came out of it. */
  onSee: (requestId: string) => void
  run: Run
}) {
  const agent = agents.find((a) => a.id === request.agentId)
  const live = request.status === 'in_progress' && agent?.status === 'working' ? agent : null
  return (
    <>
      <div className="me">{request.description || request.title}<AttachedFiles files={request.attachments} /></div>
      <div className="msg">
        <Avatar name={request.agentRole} />
        <div className="body">
          <div className="who">{request.agentRole} <small>{programOf(request.agentId)}</small></div>
          {live && <Live agentId={live.id} activity={live.activity} />}
          {!live && request.result && (
            request.status === 'blocked' ? <p className="failed-text">{request.result}</p> : <Text>{request.result}</Text>
          )}
          <ul className="task-list tasks">
            {[request, ...parts].map((t) => (
              <TaskRow key={t.id} task={t} own={t === request} agents={agents} canStart={canStart(t)} run={run} />
            ))}
          </ul>
          {!live && [request, ...parts].some((t) => t.delivered) && <button onClick={() => onSee(request.id)}>See the result</button>}
        </div>
      </div>
    </>
  )
}

function TaskRow({ task, own, agents, canStart, run }: { task: Task; own: boolean; agents: AgentCard[]; canStart: boolean; run: Run }) {
  const agent = agents.find((a) => a.id === task.agentId)
  const step = !own && task.status === 'in_progress' && agent?.status === 'working' ? lastStep(agent.activity) : null
  const tone = task.waitsFor === 'answer' || task.waitsFor === 'user' ? 'asks'
    : task.status === 'in_progress' || task.waitsFor === 'team' ? 'working' : task.status === 'blocked' ? 'stopped' : ''
  const icon = task.status === 'done' ? 'done' : tone === 'working' ? 'working' : task.status === 'blocked' ? 'stopped' : task.status === 'cancelled' ? 'cancelled' : 'waiting'
  return (
    <li>
      <span className={`check ${icon}`} aria-hidden="true">{icon === 'done' ? '✓' : ''}</span>
      <span className="task-title">{task.title} <small>· {task.agentRole}{task.from && `, from the ${task.from}`}</small></span>
      <span className={`state ${tone}`}>{statusOf(task)}</span>
      {step && <span className="task-result">{step}</span>}
      {!own && task.result && (task.status === 'done'
        ? <details className="task-result"><summary>What was done</summary>{task.result}</details>
        : <span className="task-result">{task.result}</span>)}
      {(task.status === 'in_progress' || task.waitsFor === 'team' || task.status === 'todo' || task.canContinue) && (
        <span className="task-actions row">
          {(task.status === 'in_progress' || task.waitsFor === 'team') && (
            <button onClick={() => run(() => api.stopTask(task.id))}>{task.waitsFor === 'team' ? 'Stop all' : 'Stop'}</button>
          )}
          {(task.status === 'todo' || task.canContinue) && (
            <>
              <button className={task.waitsFor === 'user' ? 'primary' : undefined} disabled={!canStart}
                onClick={() => run(() => api.continueTask(task.id))}>{task.status === 'todo' ? 'Start now' : 'Continue'}</button>
              {task.status !== 'in_review' && <button className="quiet" onClick={() => run(() => api.cancelTask(task.id))}>Cancel task</button>}
            </>
          )}
        </span>
      )}
    </li>
  )
}

/** An agent at work: what it last said and did, with all its steps folded away. */
function Live({ agentId, activity }: { agentId: string; activity: Activity[] }) {
  const typing = useTyping(agentKey(agentId))
  const said = activity.filter((a) => a.event.type === 'text').at(-1)
  const step = lastStep(activity)
  const steps = activity.filter((a) => line(a, activity) !== null)
  return (
    <>
      {typing ? <Text>{typing}</Text> : said?.event.type === 'text' && <Text>{said.event.text}</Text>}
      <p className="working-text" role="status">{step ?? 'Working…'}</p>
      {steps.length > 1 && (
        <details className="steps">
          <summary>All steps ({steps.length})</summary>
          <ul>{steps.map((a) => <li key={a.id} className={a.event.type === 'text' ? '' : a.event.type === 'tool' ? 'tool' : 'warn'}>{line(a, activity)}</li>)}</ul>
        </details>
      )}
    </>
  )
}

function lastStep(activity: Activity[]): string | null {
  const last = activity.filter((a) => a.event.type === 'tool' || a.event.type === 'denied' || (a.event.type === 'limit' && a.event.state !== 'ok')).at(-1)
  return last ? line(last, activity) : null
}

function line({ event }: Activity, all: Activity[]): string | null {
  switch (event.type) {
    case 'text': return event.text
    case 'tool': return `${event.summary}${failed(event.id, all) ? ' (did not work)' : ''}`
    case 'denied': return `Not allowed: ${event.tool}`
    case 'limit': return event.state === 'ok' ? null : limitText(event)
    default: return null
  }
}

const failed = (id: string, all: Activity[]): boolean =>
  all.some(({ event }) => event.type === 'tool_result' && event.id === id && !event.ok)

const clock = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
function limitText(event: Extract<AgentEvent, { type: 'limit' }>): string {
  const what = event.state === 'reached' ? 'The plan’s usage limit is reached.' : 'The plan’s usage limit is close.'
  return event.resetsAt ? `${what} It resets ${clock.format(event.resetsAt * 1000)}.` : what
}

export function statusOf(task: Task): string {
  switch (task.waitsFor) {
    case 'previous': return task.after ? `Starts after “${task.after}”` : `Starts after the ${task.from}’s task is done`
    case 'user': return 'Waiting for your OK'
    case 'answer': return 'Waiting for your answer'
    case 'agent': return task.status === 'in_review' ? STATUS.in_review : 'Next in line'
    case 'team': return 'The team is working on it'
    default: return STATUS[task.status]
  }
}

/** One agent's answer in a conversation. */
export function AnswerBody({ message }: { message: ChatMessage }) {
  const typing = useTyping(answerKey(message.id))
  if (message.status === 'working') {
    const text = typing ?? message.text
    return (
      <>
        {text && <Text>{text}</Text>}
        <p className="working-text" role="status">{message.step ?? (text ? 'Writing…' : 'Thinking…')}</p>
      </>
    )
  }
  if (message.status === 'failed') return <p className="failed-text">{message.text}</p>
  return (
    <>
      <Text>{message.text}</Text>
      {message.status === 'stopped' && message.text !== 'Stopped.' && <p className="hint">Stopped before it finished.</p>}
    </>
  )
}
