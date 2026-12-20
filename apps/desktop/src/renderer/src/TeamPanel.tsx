import type { AgentEvent } from '@ensemble/adapters/types'
import type { Activity, AgentCard, AgentStatus, Message, ProjectDetail, Task, TaskStatus, Team } from '@ensemble/core/types'
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { AgentSetup } from '../../api'
import { api, messageOf, onChange } from './api'
import { AddAgent } from './AddAgent'
import { Dialog } from './Dialog'
import { SetupCard } from './SetupCard'

interface Props {
  project: ProjectDetail
  onError: (message: string) => void
  /** The project has a new checkpoint. */
  onMerged: (project: ProjectDetail) => void
  children: ReactNode
}

const AGENT_STATUS: Record<AgentStatus, string> = {
  idle: 'Ready', working: 'Working', waiting: 'Waiting for you', stopped: 'Stopped', error: 'Needs attention'
}
const TASK_STATUS: Record<TaskStatus, string> = {
  todo: 'Waiting', in_progress: 'In progress', in_review: 'In review', done: 'Done', blocked: 'Not finished', cancelled: 'Cancelled'
}

export function TeamPanel({ project, onError, onMerged, children }: Props) {
  const [team, setTeam] = useState<Team | null>(null)
  const [setups, setSetups] = useState<AgentSetup[] | null>(null)
  const [prompt, setPrompt] = useState('')
  const [chosen, setChosen] = useState('')
  const [removing, setRemoving] = useState<AgentCard | null>(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)

  const run = useCallback(async (work: () => Promise<void>) => {
    try { await work() } catch (e) { onError(messageOf(e)) }
  }, [onError])

  const loadTeam = useCallback(() => run(async () => setTeam(await api.getTeam(project.id))), [run, project.id])
  const loadSetups = useCallback((recheck: boolean) => run(async () => setSetups(await api.getSetups(recheck))), [run])

  useEffect(() => {
    void loadTeam()
    void loadSetups(true)
    return onChange((what) => {
      if (what === project.id) void loadTeam()
      if (what === 'setup') void loadSetups(false)
    })
  }, [loadTeam, loadSetups, project.id])

  // A finished task may have added a checkpoint, which belongs to the project.
  const doneCount = team?.tasks.filter((t) => t.status === 'done').length
  const lastDone = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (lastDone.current !== undefined && doneCount !== lastDone.current) {
      void run(async () => onMerged(await api.openProject(project.id)))
      void loadSetups(true) // Shows how much of the plan the task used.
    }
    lastDone.current = doneCount
  }, [doneCount, loadSetups, onMerged, project.id, run])

  if (!team || !setups) return <div className="columns"><section />{children}</div>

  const isReady = (adapter: string) => setups.some((s) => s.id === adapter && s.installed && s.signedIn)
  const nameOf = (adapter: string) => setups.find((s) => s.id === adapter)?.name ?? adapter
  const connected = setups.filter((s) => isReady(s.id) && !s.busy)
  const others = setups.filter((s) => !connected.includes(s))
  // The chosen agent, or the first one that is free.
  const agent = team.agents.find((a) => a.id === chosen) ?? team.agents.find((a) => a.status !== 'working') ?? team.agents[0]
  const canWork = (a: AgentCard | undefined) => a !== undefined && a.status !== 'working' && isReady(a.adapter)

  const start = async (saveChanges: boolean) => {
    if (!agent) return
    setBusy(true)
    await run(async () => {
      const result = await api.startTask({ agentId: agent.id, prompt, saveChanges })
      setAsking(result.status === 'needs_save')
      if (result.status === 'started') { setPrompt(''); setChosen('') }
    })
    setBusy(false)
  }
  const remove = async () => {
    setBusy(true)
    await run(() => api.removeAgent(removing!.id))
    setRemoving(null)
    setBusy(false)
  }
  const submit = (event: FormEvent) => { event.preventDefault(); void start(false) }

  return (
    <div className="columns">
      <section>
        <h3>Team</h3>
        {team.agents.length === 0 && <p className="empty">Nobody in the team yet.</p>}
        {team.agents.map((a) => (
          <AgentView key={a.id} agent={a} name={nameOf(a.adapter)} onRemove={() => setRemoving(a)} />
        ))}
        {agent && !project.missing && (
          <form className="field" onSubmit={submit}>
            <label htmlFor="task"><strong>Give a task</strong></label>
            {team.agents.length > 1 && (
              <div className="row">
                <label htmlFor="who">To</label>
                <select id="who" value={agent.id} onChange={(e) => setChosen(e.target.value)}>
                  {team.agents.map((a) => <option key={a.id} value={a.id}>{a.role} ({nameOf(a.adapter)})</option>)}
                </select>
              </div>
            )}
            <textarea id="task" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)}
              placeholder="Make a start screen with a Play button" />
            <div className="row">
              <button className="primary" disabled={busy || !canWork(agent) || !prompt.trim()}>Start task</button>
              {agent.status === 'working' && <span className="hint">The {agent.role} is busy. Others can still start.</span>}
              {!isReady(agent.adapter) && <span className="hint">Connect {nameOf(agent.adapter)} below first.</span>}
            </div>
          </form>
        )}
        {connected.length > 0 && <AddAgent projectId={project.id} choices={connected} taken={team.agents.map((a) => a.role)} run={run} />}

        {connected.length > 0 && <h3>Connected</h3>}
        {connected.map((s) => <SetupCard key={s.id} setup={s} onError={onError} />)}
        {others.length > 0 && <h3>Connect an agent</h3>}
        {others.map((s) => <SetupCard key={s.id} setup={s} onError={onError} />)}
      </section>

      <div className="side">
        <section>
          <h3>Tasks</h3>
          {team.tasks.length === 0 && <p className="empty">No tasks yet.</p>}
          <ul className="tasks">
            {team.tasks.map((t) => <TaskView key={t.id} task={t} canStart={canWork(team.agents.find((a) => a.id === t.agentId))} run={run} />)}
          </ul>
        </section>
        {team.messages.length > 0 && (
          <section>
            <h3>Messages</h3>
            <Messages messages={team.messages} />
          </section>
        )}
        {children}
      </div>

      {removing && (
        <Dialog title={`Remove the ${removing.role}?`} confirm="Remove" busy={busy} onConfirm={remove} onCancel={() => setRemoving(null)}>
          <p>Finished work stays in the project. Its unfinished tasks can no longer be continued.</p>
        </Dialog>
      )}

      {asking && (
        <Dialog title="Save your own changes first?" confirm="Save and start" busy={busy}
          onConfirm={() => start(true)} onCancel={() => setAsking(false)}>
          <p>This folder has changes that are not in a checkpoint yet. The agent can only see saved work.</p>
          <p>Ensemble saves them as a checkpoint called “Your changes”, then starts the task.</p>
        </Dialog>
      )}
    </div>
  )
}

function TaskView({ task, canStart, run }: { task: Task; canStart: boolean; run: (work: () => Promise<void>) => Promise<void> }) {
  return (
    <li>
      <strong>{task.title}</strong>
      <span className="hint">{task.agentRole}{task.from && `, from the ${task.from}`}</span>
      <span className={`status ${task.status === 'in_progress' ? 'working' : task.status === 'blocked' ? 'error-text' : ''}`}>
        {task.waitsFor === 'previous' ? `Starts after the ${task.from}’s task is done`
          : task.waitsFor === 'user' ? 'Waiting for your OK'
            : task.waitsFor === 'agent' ? 'Next in line' : TASK_STATUS[task.status]}
      </span>
      {task.result && <span className="result">{task.result}</span>}
      {task.status === 'in_progress' && <button onClick={() => run(() => api.stopTask(task.id))}>Stop</button>}
      {task.canContinue && <button disabled={!canStart} onClick={() => run(() => api.continueTask(task.id))}>Continue</button>}
      {task.status === 'todo' && (
        <span className="row">
          <button disabled={!canStart} onClick={() => run(() => api.continueTask(task.id))}>Start now</button>
          <button className="quiet" onClick={() => run(() => api.cancelTask(task.id))}>Cancel task</button>
        </span>
      )}
    </li>
  )
}

/** What the agents told each other. */
function Messages({ messages }: { messages: Message[] }) {
  const list = useRef<HTMLUListElement>(null)
  const lastId = messages.at(-1)?.id
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }) }, [lastId])
  return (
    <ul className="messages" ref={list} tabIndex={0} aria-label="Messages in the team">
      {messages.map((m) => (
        <li key={m.id}>
          <strong>{m.from ?? 'You'} to {m.to ?? 'everyone'}</strong>
          <span>{m.text}</span>
        </li>
      ))}
    </ul>
  )
}

function AgentView({ agent, name, onRemove }: { agent: AgentCard; name: string; onRemove: () => void }) {
  const list = useRef<HTMLUListElement>(null)
  const lastId = agent.activity.at(-1)?.id
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }) }, [lastId])

  return (
    <article className="agent" aria-label={`${agent.role}, ${name}`}>
      <div className="between">
        <span><strong>{agent.role}</strong> <span className="hint">{name}</span></span>
        <span className={`status ${agent.status === 'working' ? 'working' : agent.status === 'error' ? 'error-text' : ''}`}>
          {AGENT_STATUS[agent.status]}
        </span>
      </div>
      {agent.activity.length > 0 && (
        <ul className="activity" ref={list} tabIndex={0} aria-label="What the agent did">
          {agent.activity.map((a) => <ActivityLine key={a.id} activity={a} all={agent.activity} />)}
        </ul>
      )}
      {agent.status !== 'working' && <div className="row actions"><button className="quiet" onClick={onRemove}>Remove from team</button></div>}
    </article>
  )
}

function ActivityLine({ activity: { event }, all }: { activity: Activity; all: Activity[] }) {
  switch (event.type) {
    case 'text': return <li>{event.text}</li>
    case 'tool': return <li className="step">{event.summary}{failed(event.id, all) && ' (did not work)'}</li>
    case 'denied': return <li className="warn">Not allowed: {event.tool}</li>
    case 'limit': return event.state === 'ok' ? null : <li className="warn">{limitText(event)}</li>
    default: return null // The result is shown on the task.
  }
}

const failed = (id: string, all: Activity[]): boolean =>
  all.some(({ event }) => event.type === 'tool_result' && event.id === id && !event.ok)

const clock = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
function limitText(event: Extract<AgentEvent, { type: 'limit' }>): string {
  const what = event.state === 'reached' ? 'The plan’s usage limit is reached.' : 'The plan’s usage limit is close.'
  return event.resetsAt ? `${what} It resets ${clock.format(event.resetsAt * 1000)}.` : what
}
