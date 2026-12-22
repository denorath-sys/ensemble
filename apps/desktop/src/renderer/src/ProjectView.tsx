import type {
  AgentCard, ApprovalLevel, Chat, Checkpoint, ConnectorView, Estimate as Learned, Message, ProjectDetail, Task, Team
} from '@ensemble/core/types'
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type { AgentSetup } from '../../api'
import { AddAgent } from './AddAgent'
import { api, messageOf, onChange } from './api'
import { ApprovalPicker } from './ApprovalPicker'
import { AttachButton, AttachedFiles, useAttachments } from './Attach'
import { Avatar } from './Avatar'
import { Dialog } from './Dialog'
import { Estimate } from './Estimate'
import { QuestionCard } from './Questions'
import { ResultView } from './ResultView'
import { AnswerBody, RequestBlock, useFollow } from './Stream'
import { suggestTeam } from './suggestTeam'

interface Props {
  project: ProjectDetail
  setups: AgentSetup[]
  onChange: (project: ProjectDetail) => void
  onError: (message: string) => void
  onAgents: () => void
  onForgotten: () => void
}

const LEVEL: Record<ApprovalLevel, string> = {
  auto: 'Works on its own', big_decisions: 'Asks you about big decisions', every_step: 'Asks you at every step'
}
const AGENT_STATUS: Record<AgentCard['status'], string> = {
  idle: 'ready', working: 'working', waiting: 'waiting for you', stopped: 'stopped', error: 'needs attention'
}
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** A project as one conversation with its team: requests, the work they became, questions, and talk. */
export function ProjectView({ project, setups, onChange: onProject, onError, onAgents, onForgotten }: Props) {
  const [team, setTeam] = useState<Team | null>(null)
  const [chat, setChat] = useState<Chat | null>(null)
  const [estimates, setEstimates] = useState<Record<string, Learned>>({})
  const [connectors, setConnectors] = useState<ConnectorView[]>([])
  const [menu, setMenu] = useState(false)
  const [panel, setPanel] = useState(false)
  /** The request whose result is open next to the conversation. Null inside: the project's files. */
  const [seeing, setSeeing] = useState<{ requestId: string | null } | null>(null)
  const closeResult = useCallback(() => setSeeing(null), [])

  const run = useCallback(async (work: () => Promise<void>) => {
    try { await work() } catch (e) { onError(messageOf(e)) }
  }, [onError])
  const load = useCallback(() => run(async () => {
    const [t, c] = await Promise.all([api.getTeam(project.id), api.getProjectChat(project.id)])
    setTeam(t)
    setChat(c)
  }), [run, project.id])
  const loadEstimates = useCallback(() => run(async () => {
    const [e, c] = await Promise.all([api.getEstimates(), api.getConnectors()])
    setEstimates(e)
    setConnectors(c)
  }), [run])

  useEffect(() => {
    void load()
    void loadEstimates()
    return onChange((what) => {
      if (what === project.id || what === chat?.id) void load()
      if (what === 'connectors') void loadEstimates()
    })
  }, [load, loadEstimates, project.id, chat?.id])

  // A finished task may have added a checkpoint, and shows how much of the plan it used.
  const doneCount = team?.tasks.filter((t) => t.status === 'done').length
  const lastDone = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (lastDone.current !== undefined && doneCount !== lastDone.current) {
      void run(async () => onProject(await api.openProject(project.id)))
      void api.getSetups(true).catch(() => {})
      void loadEstimates()
    }
    lastDone.current = doneCount
  }, [doneCount, loadEstimates, onProject, project.id, run])

  const nameOf = (adapter: string) => setups.find((s) => s.id === adapter)?.name ?? adapter
  const isReady = (adapter: string) => setups.some((s) => s.id === adapter && s.installed && s.signedIn)
  const programOf = (agentId: string) => nameOf(team?.agents.find((a) => a.id === agentId)?.adapter ?? '')
  const canWork = (a: AgentCard | undefined) => a !== undefined && a.status !== 'working' && isReady(a.adapter)

  const entries = team ? streamOf(team, chat) : []
  const follow = useFollow(JSON.stringify([entries.length, team?.questions.length, chat?.messages.at(-1)?.text.length, team?.agents.map((a) => a.activity.at(-1)?.id)]))

  return (
    <div className={seeing ? 'project seeing' : panel ? 'project panel-open' : 'project'}>
      <div className="column">
        <header className="top">
          <h1>{project.name}</h1>
          <div className="meta">
            <button className="pill" aria-haspopup="dialog" aria-expanded={menu} onClick={() => setMenu(!menu)}>{LEVEL[project.approvalLevel]}</button>
            <button className="quiet" aria-label="Project settings" onClick={() => setMenu(!menu)}>⋯</button>
            <button className="quiet panel-toggle" aria-label="Show the team" onClick={() => setPanel(!panel)}>Team</button>
          </div>
        </header>
        {menu && <ProjectMenu project={project} run={run} onProject={onProject} onForgotten={onForgotten} onClose={() => setMenu(false)} />}
        {project.missing && (
          <p className="error banner">This folder was moved or deleted. Put it back, or use “Open folder…” to open it from its new place.</p>
        )}

        <section className="stream" ref={follow} aria-label="Conversation with the team">
          <div className="col">
            {team && team.agents.length === 0 && <EmptyTeam projectId={project.id} setups={setups} run={run} onAgents={onAgents} />}
            {team && entries.map((e) => <Entry key={e.key} entry={e} team={team} programOf={programOf} nameOf={nameOf} canWork={canWork} onSee={(requestId) => setSeeing({ requestId })} run={run} />)}
            {team?.questions.map((q) => (
              <QuestionCard key={q.id} question={q} run={run}
                program={programOf(team.tasks.find((t) => t.id === q.taskId)?.agentId ?? '')} />
            ))}
          </div>
        </section>

        {team && !project.missing && team.agents.length + setups.filter((s) => s.installed && s.signedIn).length > 0 && (
          <Composer project={project} team={team} chat={chat} setups={setups} estimates={estimates} connectors={connectors}
            canWork={canWork} nameOf={nameOf} run={run} onChat={setChat} />
        )}
      </div>

      {seeing ? (
        <ResultView key={seeing.requestId ?? 'files'} projectId={project.id} requestId={seeing.requestId} version={project.checkpoints[0]?.id} run={run} onClose={closeResult} />
      ) : (
        <aside className="panel" aria-label="Team, files and checkpoints">
          {team && <TeamSide project={project} team={team} setups={setups} nameOf={nameOf} run={run} onProject={onProject} onAgents={onAgents} onFiles={() => setSeeing({ requestId: null })} />}
        </aside>
      )}
    </div>
  )
}

type StreamEntry =
  | { kind: 'request'; key: string; at: number; request: Task; parts: Task[] }
  | { kind: 'message'; key: string; at: number; message: Message }
  | { kind: 'talk'; key: string; at: number; chat: Chat; question: Chat['messages'][number] }

function streamOf(team: Team, chat: Chat | null): StreamEntry[] {
  const requests = team.tasks.filter((t) => t.requestId === t.id)
  const entries: StreamEntry[] = [
    ...requests.map((r) => ({
      kind: 'request' as const, key: `r${r.id}`, at: r.createdAt, request: r,
      parts: team.tasks.filter((t) => t.requestId === r.id && t.id !== r.id).sort((a, b) => a.createdAt - b.createdAt)
    })),
    ...team.messages.map((m) => ({ kind: 'message' as const, key: `m${m.id}`, at: m.createdAt, message: m })),
    ...(chat?.messages.filter((m) => !m.adapter).map((q) => ({ kind: 'talk' as const, key: `t${q.id}`, at: q.createdAt, chat, question: q })) ?? [])
  ]
  return entries.sort((a, b) => a.at - b.at)
}

function Entry({ entry, team, programOf, nameOf, canWork, onSee, run }: {
  entry: StreamEntry
  team: Team
  programOf: (agentId: string) => string
  nameOf: (adapter: string) => string
  canWork: (a: AgentCard | undefined) => boolean
  onSee: (requestId: string) => void
  run: (work: () => Promise<void>) => Promise<void>
}) {
  if (entry.kind === 'request') {
    return <RequestBlock request={entry.request} parts={entry.parts} agents={team.agents} programOf={programOf}
      canStart={(t) => canWork(team.agents.find((a) => a.id === t.agentId))} onSee={onSee} run={run} />
  }
  if (entry.kind === 'message') {
    const m = entry.message
    return <p className="note-line"><strong>{m.from ?? 'You'} to {m.to ?? 'everyone'}:</strong> {m.text}</p>
  }
  const answers = entry.chat.messages.filter((m) => m.replyTo === entry.question.id)
  return (
    <>
      <div className="me"><span className="tag">Just talk</span>{entry.question.text}<AttachedFiles files={entry.question.attachments} /></div>
      {answers.map((a) => (
        <div className="msg" key={a.id}>
          <Avatar name={nameOf(a.adapter!)} colourOf={a.adapter!} />
          <div className="body">
            <div className="who">{nameOf(a.adapter!)} <small>reads the project, changes nothing</small></div>
            <AnswerBody message={a} />
          </div>
        </div>
      ))}
    </>
  )
}

/** No team yet: suggest one from what is connected. */
function EmptyTeam({ projectId, setups, run, onAgents }: { projectId: string; setups: AgentSetup[]; run: (w: () => Promise<void>) => Promise<void>; onAgents: () => void }) {
  const [busy, setBusy] = useState(false)
  const connected = setups.filter((s) => s.installed && s.signedIn && !s.busy).map((s) => s.id)
  const suggested = suggestTeam(connected)
  const nameOf = (adapter: string) => setups.find((s) => s.id === adapter)?.name ?? adapter
  const add = async () => {
    setBusy(true)
    await run(async () => { for (const member of suggested) await api.addAgent({ projectId, ...member }) })
    setBusy(false)
  }
  if (suggested.length === 0) {
    return (
      <div className="card suggest">
        <strong>Connect an agent first</strong>
        <p>Ensemble works with the AI apps you already use, like Claude Code, Codex and Antigravity, through your own plans.</p>
        <button className="primary" onClick={onAgents}>Go to Agents</button>
      </div>
    )
  }
  return (
    <div className="card suggest">
      <strong>Your team</strong>
      <p>The manager splits up what you ask for, gives each part to the right agent, and checks the result.</p>
      <ul className="team-pick">
        {suggested.map((m) => <li key={m.role}><Avatar name={m.role} small /><strong>{m.role}</strong> <span className="hint">{nameOf(m.adapter)}</span></li>)}
      </ul>
      <div className="row">
        <button className="primary" disabled={busy} onClick={add}>Use this team</button>
        <span className="hint">Or add people one by one in the panel on the right.</span>
      </div>
    </div>
  )
}

/** Where the user writes: a task for the team, or just a question. */
function Composer({ project, team, chat, setups, estimates, connectors, canWork, nameOf, run, onChat }: {
  project: ProjectDetail
  team: Team
  chat: Chat | null
  setups: AgentSetup[]
  estimates: Record<string, Learned>
  connectors: ConnectorView[]
  canWork: (a: AgentCard | undefined) => boolean
  nameOf: (adapter: string) => string
  run: (work: () => Promise<void>) => Promise<void>
  onChat: (chat: Chat) => void
}) {
  const [mode, setMode] = useState<'task' | 'talk'>('task')
  const [text, setText] = useState<string | null>(null)
  const [chosen, setChosen] = useState('')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const attached = useAttachments(run)

  const manager = team.agents.find((a) => a.isManager)
  const agent = team.agents.find((a) => a.id === chosen) ?? manager ?? team.agents.find((a) => a.status !== 'working') ?? team.agents[0]
  // Talking needs no team: any connected program will do.
  const programs = setups.filter((s) => s.installed && s.signedIn && !s.busy)
  const talkTo = programs.some((p) => p.id === chosen) ? chosen : agent && programs.some((p) => p.id === agent.adapter) ? agent.adapter : programs[0]?.id
  const talking = mode === 'talk' || team.agents.length === 0
  const answering = chat?.working ?? false
  // The goal is the obvious first request to a manager.
  const request = text ?? (!talking && manager && team.tasks.length === 0 ? project.goal : '')

  const send = async (saveChanges: boolean) => {
    setBusy(true)
    await run(async () => {
      if (talking) {
        if (!talkTo) return
        const target = chat ?? await api.newChat({ projectId: project.id, with: [talkTo] })
        onChat(await api.sendChat({ chatId: target.id, text: request, with: [talkTo], attachments: attached.ids }))
        setText(null)
        attached.clear()
        return
      }
      const result = await api.startTask({ agentId: agent!.id, prompt: request, saveChanges, attachments: attached.ids })
      setAsking(result.status === 'needs_save')
      if (result.status === 'started') { setText(null); setChosen(''); attached.clear() }
    })
    setBusy(false)
  }
  const ready = request.trim() !== '' && !busy && !attached.adding && (talking ? !!talkTo && !answering : canWork(agent))
  const submit = (event: FormEvent) => { event.preventDefault(); if (ready) void send(false) }
  const enter = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (ready) void send(false) }
  }
  const label = talking ? 'Ask something' : agent?.isManager ? 'What should the team do?' : 'Give a task'

  return (
    <form className="composer" onSubmit={submit}>
      <div {...attached.box}>
        <AttachedFiles files={attached.files} adding={attached.adding} onRemove={attached.remove} />
        <textarea aria-label={label} rows={1} value={request} onChange={(e) => setText(e.target.value)} onKeyDown={enter}
          placeholder={talking ? 'Ask about the project. Nothing is changed.' : agent?.isManager ? 'Ask the team for something…' : 'Make a start screen with a Play button'} />
        <div className="bar">
          <div className="to">
            <AttachButton to={attached} />
            <label htmlFor="to">To</label>
            {talking ? (
              <select id="to" value={talkTo ?? ''} onChange={(e) => setChosen(e.target.value)}>
                {programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            ) : (
              <select id="to" value={agent?.id ?? ''} onChange={(e) => setChosen(e.target.value)}>
                {team.agents.map((a) => <option key={a.id} value={a.id}>{a.role} ({nameOf(a.adapter)})</option>)}
              </select>
            )}
            {team.agents.length > 0 && (
              <span className="seg" role="radiogroup" aria-label="Kind of message">
                <label><input type="radio" name="mode" checked={!talking} onChange={() => setMode('task')} />Give a task</label>
                <label><input type="radio" name="mode" checked={talking} onChange={() => setMode('talk')} />Just talk</label>
              </span>
            )}
            {talking && <span>· reads the project, changes nothing</span>}
            {!talking && agent?.status === 'working' && <span>· the {agent.role} is busy</span>}
          </div>
          {talking && answering
            ? <button type="button" onClick={() => chat && run(() => api.stopChat(chat.id))}>Stop</button>
            : <button className="primary send" aria-label="Send" disabled={!ready}>↑</button>}
        </div>
      </div>
      {!talking && agent && (
        <Estimate adapters={[...new Set(agent.isManager ? team.agents.map((a) => a.adapter) : [agent.adapter])]}
          setups={setups} estimates={estimates} connectors={connectors} forTeam={agent.isManager} />
      )}
      {asking && (
        <Dialog title="Save your own changes first?" confirm="Save and start" busy={busy}
          onConfirm={() => send(true)} onCancel={() => setAsking(false)}>
          <p>This folder has changes that are not in a checkpoint yet. The agent can only see saved work.</p>
          <p>Ensemble saves them as a checkpoint called “Your changes”, then starts the task.</p>
        </Dialog>
      )}
    </form>
  )
}

/** The goal, how often the team asks, and the folder. */
function ProjectMenu({ project, run, onProject, onForgotten, onClose }: {
  project: ProjectDetail
  run: (work: () => Promise<void>) => Promise<void>
  onProject: (p: ProjectDetail) => void
  onForgotten: () => void
  onClose: () => void
}) {
  const [goal, setGoal] = useState(project.goal)
  const [forgetting, setForgetting] = useState(false)
  const save = (change: Parameters<typeof api.updateProject>[1]) => run(async () => onProject(await api.updateProject(project.id, change)))
  useEffect(() => {
    const close = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [onClose])
  return (
    <div className="popover" role="dialog" aria-label="Project settings">
      <label className="field">
        <span>Goal</span>
        <textarea rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="What should the team make?" />
      </label>
      {goal.trim() !== project.goal && (
        <div className="row">
          <button className="primary" onClick={() => save({ goal })}>Save goal</button>
          <button onClick={() => setGoal(project.goal)}>Undo</button>
        </div>
      )}
      <ApprovalPicker value={project.approvalLevel} onChange={(approvalLevel) => save({ approvalLevel })} />
      <div className="menu-list">
        {!project.missing && <button onClick={() => run(() => api.revealProject(project.id))}>Show folder</button>}
        <button className="danger" onClick={() => setForgetting(true)}>Remove from list</button>
        <button onClick={onClose}>Close</button>
      </div>
      {forgetting && (
        <Dialog title={`Remove “${project.name}” from the list?`} confirm="Remove from list"
          onConfirm={() => run(async () => { await api.forgetProject(project.id); onForgotten() })} onCancel={() => setForgetting(false)}>
          <p>The folder and all its files stay on your computer. Its goal, checkpoint list and conversation in Ensemble are removed.</p>
        </Dialog>
      )}
    </div>
  )
}

/** The side panel: who is in the team, the folder, and the checkpoints. */
function TeamSide({ project, team, setups, nameOf, run, onProject, onAgents, onFiles }: {
  project: ProjectDetail
  team: Team
  setups: AgentSetup[]
  nameOf: (adapter: string) => string
  run: (work: () => Promise<void>) => Promise<void>
  onProject: (p: ProjectDetail) => void
  onAgents: () => void
  onFiles: () => void
}) {
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<AgentCard | null>(null)
  const [returning, setReturning] = useState<Checkpoint | null>(null)
  const [busy, setBusy] = useState(false)
  const connected = setups.filter((s) => s.installed && s.signedIn && !s.busy)
  const used = (adapter: string) => Math.max(0, ...(setups.find((s) => s.id === adapter)?.usage.map((u) => u.usedPercent) ?? []))

  const remove = async () => {
    setBusy(true)
    await run(() => api.removeAgent(removing!.id))
    setRemoving(null)
    setBusy(false)
  }
  const goBack = async () => {
    setBusy(true)
    await run(async () => onProject(await api.goBack(project.id, returning!.id)))
    setReturning(null)
    setBusy(false)
  }

  return (
    <>
      <section>
        <h2>Team</h2>
        {team.agents.length === 0 && <p className="hint">Nobody yet.</p>}
        {team.agents.map((a) => {
          const percent = used(a.adapter)
          return (
            <div className="member" key={a.id} role="group" aria-label={`${a.role}, ${nameOf(a.adapter)}`}>
              <Avatar name={a.role} />
              <div>
                <div className="name">{a.role}</div>
                <small>{nameOf(a.adapter)} · {AGENT_STATUS[a.status]}{percent > 0 ? ` · plan ${Math.round(percent)}% used` : ''}</small>
                {percent > 0 && <div className="plan" aria-hidden="true"><i style={{ width: `${Math.min(100, percent)}%` }} /></div>}
              </div>
              {a.status !== 'working' && <button className="quiet remove" aria-label={`Remove the ${a.role}`} onClick={() => setRemoving(a)}>Remove</button>}
            </div>
          )
        })}
        {connected.length > 0
          ? (adding
              ? <AddAgent projectId={project.id} choices={connected} taken={team.agents.map((a) => a.role)}
                  hasManager={team.agents.some((a) => a.isManager)} run={run} onDone={() => setAdding(false)} />
              : <button className="quiet link" onClick={() => setAdding(true)}>+ Add someone</button>)
          : <button className="quiet link" onClick={onAgents}>Connect an agent</button>}
      </section>

      <section>
        <h2>Files</h2>
        <button className="file" disabled={project.missing} onClick={() => run(() => api.revealProject(project.id))} title={project.path}>
          <span aria-hidden="true">📁</span><b>{project.path.split(/[\\/]/).at(-1)}</b><span className="hint">Show</span>
        </button>
        <button className="quiet link" disabled={project.missing} onClick={onFiles}>Look at the files here</button>
      </section>

      <section>
        <h2>Checkpoints</h2>
        <ol className="points timeline">
          {project.checkpoints.map((c, i) => (
            <li className="point" key={c.id}>
              <span>{c.label}</span>
              <time dateTime={new Date(c.createdAt).toISOString()}>{when.format(c.createdAt)}</time>
              {i > 0 && !project.missing && (
                <button className="quiet" aria-label={`Go back to “${c.label}”`} onClick={() => setReturning(c)}>Go back to here</button>
              )}
            </li>
          ))}
        </ol>
      </section>

      {removing && (
        <Dialog title={`Remove the ${removing.role}?`} confirm="Remove" busy={busy} onConfirm={remove} onCancel={() => setRemoving(null)}>
          <p>Finished work stays in the project. Its unfinished tasks can no longer be continued.</p>
        </Dialog>
      )}
      {returning && (
        <Dialog title={`Go back to “${returning.label}”?`} confirm="Go back" busy={busy} onConfirm={goBack} onCancel={() => setReturning(null)}>
          <p>The project folder will look like it did on {when.format(returning.createdAt)}.</p>
          <p>Nothing is lost: all checkpoints stay in the list, so you can return to a later one the same way. Changes of your own are saved as a checkpoint first.</p>
        </Dialog>
      )}
    </>
  )
}

