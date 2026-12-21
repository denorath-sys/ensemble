import type { AgentEvent } from '@ensemble/adapters/types'
import type { Activity, AgentCard, AgentStatus, ConnectorView, Estimate as Learned, Message, ProjectDetail, Team } from '@ensemble/core/types'
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { AgentSetup } from '../../api'
import { api, messageOf, onChange } from './api'
import { AddAgent } from './AddAgent'
import { Dialog } from './Dialog'
import { Estimate } from './Estimate'
import { Questions } from './Questions'
import { SetupCard } from './SetupCard'
import { suggestTeam } from './suggestTeam'
import { Tasks } from './Tasks'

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

export function TeamPanel({ project, onError, onMerged, children }: Props) {
  const [team, setTeam] = useState<Team | null>(null)
  const [setups, setSetups] = useState<AgentSetup[] | null>(null)
  const [estimates, setEstimates] = useState<Record<string, Learned>>({})
  const [connectors, setConnectors] = useState<ConnectorView[]>([])
  const [prompt, setPrompt] = useState<string | null>(null)
  const [chosen, setChosen] = useState('')
  const [removing, setRemoving] = useState<AgentCard | null>(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)

  const run = useCallback(async (work: () => Promise<void>) => {
    try { await work() } catch (e) { onError(messageOf(e)) }
  }, [onError])

  const loadTeam = useCallback(() => run(async () => setTeam(await api.getTeam(project.id))), [run, project.id])
  const loadSetups = useCallback((recheck: boolean) => run(async () => setSetups(await api.getSetups(recheck))), [run])
  const loadEstimates = useCallback(() => run(async () => {
    const [e, c] = await Promise.all([api.getEstimates(), api.getConnectors()])
    setEstimates(e)
    setConnectors(c)
  }), [run])

  useEffect(() => {
    void loadTeam()
    void loadSetups(true)
    void loadEstimates()
    return onChange((what) => {
      if (what === project.id) void loadTeam()
      if (what === 'setup') void loadSetups(false)
      if (what === 'connectors') void loadEstimates()
    })
  }, [loadTeam, loadSetups, loadEstimates, project.id])

  // A finished task may have added a checkpoint, which belongs to the project.
  const doneCount = team?.tasks.filter((t) => t.status === 'done').length
  const lastDone = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (lastDone.current !== undefined && doneCount !== lastDone.current) {
      void run(async () => onMerged(await api.openProject(project.id)))
      void loadSetups(true) // Shows how much of the plan the task used.
      void loadEstimates()
    }
    lastDone.current = doneCount
  }, [doneCount, loadSetups, loadEstimates, onMerged, project.id, run])

  if (!team || !setups) return <div className="columns"><section />{children}</div>

  const isReady = (adapter: string) => setups.some((s) => s.id === adapter && s.installed && s.signedIn)
  const nameOf = (adapter: string) => setups.find((s) => s.id === adapter)?.name ?? adapter
  const connected = setups.filter((s) => isReady(s.id) && !s.busy)
  const others = setups.filter((s) => !connected.includes(s))
  // The chosen agent, or the manager, or the first one that is free.
  const manager = team.agents.find((a) => a.isManager)
  const agent = team.agents.find((a) => a.id === chosen) ?? manager ?? team.agents.find((a) => a.status !== 'working') ?? team.agents[0]
  const canWork = (a: AgentCard | undefined) => a !== undefined && a.status !== 'working' && isReady(a.adapter)

  // The goal is the obvious first request to a manager.
  const request = prompt ?? (manager && team.tasks.length === 0 ? project.goal : '')
  const suggested = suggestTeam(connected.map((s) => s.id))

  const start = async (saveChanges: boolean) => {
    if (!agent) return
    setBusy(true)
    await run(async () => {
      const result = await api.startTask({ agentId: agent.id, prompt: request, saveChanges })
      setAsking(result.status === 'needs_save')
      if (result.status === 'started') { setPrompt(null); setChosen('') }
    })
    setBusy(false)
  }
  const addSuggested = async () => {
    setBusy(true)
    await run(async () => {
      for (const member of suggested) await api.addAgent({ projectId: project.id, ...member })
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
      {team.questions.length > 0 && <Questions questions={team.questions} run={run} />}
      <section>
        <h3>Team</h3>
        {team.agents.length === 0 && <p className="empty">Nobody in the team yet.</p>}
        {team.agents.length === 0 && suggested.length > 0 && (
          <div className="agent">
            <p>The manager splits up what you ask for, gives each part to the right agent, and checks the result.</p>
            <ul className="suggested">
              {suggested.map((m) => <li key={m.role}><strong>{m.role}</strong> <span className="hint">{nameOf(m.adapter)}</span></li>)}
            </ul>
            <div className="row"><button className="primary" disabled={busy} onClick={addSuggested}>Use this team</button></div>
          </div>
        )}
        {team.agents.map((a) => (
          <AgentView key={a.id} agent={a} name={nameOf(a.adapter)} onRemove={() => setRemoving(a)} />
        ))}
        {agent && !project.missing && (
          <form className="field" onSubmit={submit}>
            <label htmlFor="task"><strong>{agent.isManager ? 'What should the team do?' : 'Give a task'}</strong></label>
            {team.agents.length > 1 && (
              <div className="row">
                <label htmlFor="who">To</label>
                <select id="who" value={agent.id} onChange={(e) => setChosen(e.target.value)}>
                  {team.agents.map((a) => <option key={a.id} value={a.id}>{a.role} ({nameOf(a.adapter)})</option>)}
                </select>
              </div>
            )}
            <textarea id="task" rows={3} value={request} onChange={(e) => setPrompt(e.target.value)}
              placeholder={agent.isManager ? 'A dice game for two players, on one page' : 'Make a start screen with a Play button'} />
            <div className="row">
              <button className="primary" disabled={busy || !canWork(agent) || !request.trim()}>{agent.isManager ? 'Start' : 'Start task'}</button>
              {agent.status === 'working' && <span className="hint">The {agent.role} is busy. Others can still start.</span>}
              {!isReady(agent.adapter) && <span className="hint">Connect {nameOf(agent.adapter)} below first.</span>}
            </div>
            <Estimate adapters={[...new Set(agent.isManager ? team.agents.map((a) => a.adapter) : [agent.adapter])]}
              setups={setups} estimates={estimates} connectors={connectors} forTeam={agent.isManager} />
          </form>
        )}
        {connected.length > 0 && <AddAgent projectId={project.id} choices={connected} taken={team.agents.map((a) => a.role)} hasManager={manager !== undefined} run={run} />}

        {connected.length > 0 && <h3>Connected</h3>}
        {connected.map((s) => <SetupCard key={s.id} setup={s} onError={onError} />)}
        {others.length > 0 && <h3>Connect an agent</h3>}
        {others.map((s) => <SetupCard key={s.id} setup={s} onError={onError} />)}
      </section>

      <div className="side">
        <section>
          <h3>Tasks</h3>
          <Tasks tasks={team.tasks} canStart={(t) => canWork(team.agents.find((a) => a.id === t.agentId))} run={run} />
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
        <span className={`status ${agent.status === 'working' ? 'working' : agent.status === 'error' ? 'error-text' : agent.status === 'waiting' ? 'asks' : ''}`}>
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
