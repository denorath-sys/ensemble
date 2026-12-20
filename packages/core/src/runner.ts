import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentAdapter, AgentEvent, AgentRun, RunResult } from '@ensemble/adapters/types'
import { TeamServer } from '@ensemble/mcp-server'
import {
  catchUp, commitAll, excludeSecrets, gitDir, hasChanges, hasConflictMarkers, headCommit, mergeBranch,
  removeWorktree, retireBranch, useWorktree
} from './git'
import { instructionsFor, writeTeamFiles, type Teammate } from './instructions'
import type { ProjectStore } from './projects'
import { branchOf, Teamwork, type Member } from './teamwork'
import {
  UserError,
  type Activity, type AddAgentInput, type AgentCard, type ApprovalLevel, type ProjectDetail, type StartTaskInput, type StartTaskResult,
  type Task, type TaskStatus, type Team
} from './types'

interface AgentRow { id: string; project_id: string; adapter: string; role: string; status: AgentCard['status']; worktree_path: string; removed_at: number | null }
interface TaskRow {
  id: string; project_id: string; title: string; description: string; status: TaskStatus
  assignee_id: string; result: string | null; branch: string; created_at: number; external_id: string | null
  agent_role: string; agent_removed: number | null; parent_id: string | null; parent_status: TaskStatus | null
  parent_role: string | null; parent_result: string | null; approval_level: ApprovalLevel
}

interface Options {
  db: DatabaseSync
  projects: ProjectStore
  adapters: AgentAdapter[]
  /** Agents work here, outside the project folders. */
  worktreeRoot: string
  /** Called whenever something about a project's team changed. */
  onChange: (projectId: string) => void
}

interface Job {
  projectId: string
  taskId: string
  run: AgentRun | null
  stopped: boolean
  finished: Promise<void>
}

const ACTIVITY_LIMIT = 200
/** More would drain the plans and slow the computer down. */
const MAX_WORKING = 4
const INTERRUPTED = 'Ensemble was closed while this was running.'

/** Gives tasks to agents, records what they do, and brings finished work into the project. */
export class TaskRunner {
  private readonly o: Options
  /** Agents with a run being prepared, going on, or being merged. */
  private readonly active = new Map<string, Job>()
  /** The last git operation of each project. They take turns. */
  private readonly turns = new Map<string, Promise<unknown>>()
  private readonly teamwork: Teamwork
  private readonly server: TeamServer<Member>
  /** Tasks that were next when the app closed. Opening the app must not start work by itself. */
  private readonly held = new Set<string>()
  private closing = false

  constructor(options: Options) {
    this.o = options
    this.teamwork = new Teamwork({
      db: options.db, projects: options.projects, onChange: options.onChange,
      onMessage: (projectId) => {
        for (const [agentId, job] of this.active) if (job.projectId === projectId) void this.passOn(agentId, job)
      }
    })
    this.server = new TeamServer(this.teamwork)
    this.recover()
  }

  get busy(): boolean { return this.active.size > 0 }

  team(projectId: string): Team {
    const { db } = this.o
    const agents = db.prepare('SELECT * FROM agents WHERE project_id = ? AND removed_at IS NULL ORDER BY created_at, rowid').all(projectId) as unknown as AgentRow[]
    const tasks = db.prepare(`${TASK_QUERY} WHERE t.project_id = ? ORDER BY t.created_at DESC, t.rowid DESC`).all(projectId) as unknown as TaskRow[]
    return {
      agents: agents.map((a) => ({ id: a.id, adapter: a.adapter, role: a.role, status: a.status, activity: this.activity(a.id) })),
      tasks: tasks.map((t) => toTask(t, this.held.has(t.id))),
      messages: this.teamwork.messages(projectId)
    }
  }

  addAgent({ projectId, adapter, role }: AddAgentInput): void {
    const name = role.trim()
    if (!name) throw new UserError('Give the agent a role, such as Coder.')
    if (name.length > 40) throw new UserError('Keep the role under 40 characters.')
    if (!this.o.adapters.some((a) => a.id === adapter)) throw new UserError('Choose an agent first.')
    this.o.projects.get(projectId)
    const taken = this.team(projectId).agents.some((a) => a.role.toLowerCase() === name.toLowerCase())
    if (taken) throw new UserError(`There is already a ${name} in this team.`)
    const id = randomUUID()
    this.o.db
      .prepare(`INSERT INTO agents (id, project_id, adapter, role, worktree_path, created_at, read_up_to)
                VALUES (?,?,?,?,?,?, (SELECT COALESCE(MAX(id), 0) FROM messages))`)
      .run(id, projectId, adapter, name, join(this.o.worktreeRoot, projectId, id), Date.now())
    this.o.onChange(projectId)
  }

  /** Unmerged work stays on its branch in the project. */
  async removeAgent(agentId: string): Promise<void> {
    const agent = this.agent(agentId)
    if (this.active.has(agentId)) throw new UserError('Stop its task first.')
    const project = this.o.projects.get(agent.project_id)
    if (!project.missing && existsSync(agent.worktree_path)) {
      await this.inTurn(project.id, async () => {
        await this.saveLeftovers(agent.worktree_path)
        await removeWorktree(project.path, agent.worktree_path)
      })
    }
    this.o.db.prepare('UPDATE agents SET removed_at = ? WHERE id = ?').run(Date.now(), agentId)
    this.o.db.prepare("UPDATE tasks SET status = 'cancelled', result = ?, updated_at = ? WHERE assignee_id = ? AND status = 'todo'")
      .run(`The ${agent.role} left the team.`, Date.now(), agentId)
    this.o.onChange(project.id)
  }

  /** Which program an agent, or the agent of a task, runs on. */
  adapterOf(target: { agentId: string } | { taskId: string }): string {
    return this.agent('agentId' in target ? target.agentId : this.task(target.taskId).assignee_id).adapter
  }

  async startTask(input: StartTaskInput): Promise<StartTaskResult> {
    const prompt = input.prompt.trim()
    if (!prompt) throw new UserError('Describe the task first.')
    const agent = this.agent(input.agentId)
    const project = this.ready(agent)
    const saved = await this.inTurn(project.id, () => this.saveUserChanges(project, input.saveChanges === true))
    if (!saved) return { status: 'needs_save' }
    this.ready(agent) // Something may have started meanwhile.

    const id = randomUUID()
    const now = Date.now()
    this.o.db
      .prepare(`INSERT INTO tasks (id, project_id, title, description, status, assignee_id, branch, created_at, updated_at)
                VALUES (?,?,?,?,'todo',?,?,?,?)`)
      .run(id, project.id, titleOf(prompt), prompt, agent.id, branchOf(id), now, now)
    this.launch(project, agent, this.task(id))
    return { status: 'started' }
  }

  /** Picks up a stopped, interrupted or failed task where it was left, or starts a waiting one right away. */
  async continueTask(taskId: string): Promise<void> {
    const task = this.task(taskId)
    if (task.status !== 'todo' && !toTask(task).canContinue) throw new UserError('This task cannot be continued.')
    const agent = this.agent(task.assignee_id)
    this.launch(this.ready(agent), agent, task)
  }

  /** Drops a task that has not started. */
  cancelTask(taskId: string): void {
    const task = this.task(taskId)
    if (task.status !== 'todo') throw new UserError('This task has already started.')
    this.setTask(taskId, 'cancelled', null)
    this.o.onChange(task.project_id)
  }

  /** Starts every handed-on task whose turn has come and whose agent is free. */
  startWaiting(): void {
    const tasks = this.o.db.prepare(`${TASK_QUERY} WHERE t.status = 'todo' AND p.status = 'done' ORDER BY t.created_at, t.rowid`).all() as unknown as TaskRow[]
    for (const task of tasks) {
      if (this.closing || this.active.size >= MAX_WORKING) return
      if (this.held.has(task.id) || task.approval_level === 'every_step' || this.active.has(task.assignee_id)) continue
      const project = this.o.projects.get(task.project_id)
      if (!project.missing) this.launch(project, this.agent(task.assignee_id), task)
    }
  }

  stopTask(taskId: string): void {
    const job = [...this.active.values()].find((j) => j.taskId === taskId)
    if (!job) return
    job.stopped = true
    job.run?.stop()
  }

  /** Takes a project off the list and clears the agents' copies. Unmerged work stays on its branch in the project. */
  async forget(projectId: string): Promise<void> {
    if ([...this.active.values()].some((j) => j.projectId === projectId)) throw new UserError('Stop the running tasks first.')
    const project = this.o.projects.get(projectId)
    const agents = this.o.db.prepare('SELECT worktree_path FROM agents WHERE project_id = ? AND removed_at IS NULL').all(projectId) as unknown as AgentRow[]
    for (const { worktree_path: worktree } of agents) {
      if (project.missing || !existsSync(worktree)) continue
      await this.saveLeftovers(worktree)
      await removeWorktree(project.path, worktree)
    }
    if (!project.missing) await rm(join(this.o.worktreeRoot, projectId), { recursive: true, force: true })
    this.o.projects.forget(projectId)
  }

  /** Stops everything and waits until the work so far is saved. */
  async shutdown(): Promise<void> {
    this.closing = true
    const jobs = [...this.active.values()]
    for (const job of jobs) { job.stopped = true; job.run?.stop() }
    await Promise.all(jobs.map((j) => j.finished))
    await this.server.close()
  }

  private ready(agent: AgentRow): ProjectDetail {
    if (this.closing) throw new UserError('Ensemble is closing.')
    if (agent.removed_at !== null) throw new UserError('This agent is no longer in the team.')
    const project = this.o.projects.get(agent.project_id)
    if (project.missing) throw new UserError('The project folder could not be found.')
    if (this.active.has(agent.id)) throw new UserError(`The ${agent.role} is still working on another task.`)
    if (this.active.size >= MAX_WORKING) throw new UserError(`${MAX_WORKING} agents are already working. Wait until one is done.`)
    return project
  }

  private async saveUserChanges(project: ProjectDetail, allowed: boolean): Promise<boolean> {
    if (!(await hasChanges(project.path))) return true
    if (!allowed) return false
    await excludeSecrets(project.path)
    // Only secret files may have been left, and those are ignored from now on.
    if (await hasChanges(project.path)) {
      this.o.projects.addCheckpoint(project.id, await commitAll(project.path, 'Your changes'), 'Your changes')
    }
    return true
  }

  /** Git cannot do two things in one project at once, so saving, preparing and merging wait for each other. */
  private inTurn<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const mine = (this.turns.get(projectId) ?? Promise.resolve()).then(work)
    this.turns.set(projectId, mine.catch(() => {}))
    return mine
  }

  private launch(project: ProjectDetail, agent: AgentRow, task: TaskRow): void {
    const job: Job = { projectId: project.id, taskId: task.id, run: null, stopped: false, finished: Promise.resolve() }
    this.active.set(agent.id, job)
    this.held.delete(task.id)
    this.setTask(task.id, 'in_progress', null)
    this.setAgent(agent.id, 'working')
    this.o.onChange(project.id)

    job.finished = this.execute(project, agent, task, job)
      .catch((error) => {
        console.error('Task failed', error)
        this.setTask(task.id, 'blocked', error instanceof UserError ? error.message : 'Something went wrong. The work so far was kept.')
        this.setAgent(agent.id, 'error')
      })
      .finally(() => {
        this.active.delete(agent.id)
        this.startWaiting()
        this.o.onChange(project.id)
      })
  }

  private async execute(project: ProjectDetail, agent: AgentRow, task: TaskRow, job: Job): Promise<void> {
    const adapter = this.o.adapters.find((a) => a.id === agent.adapter)
    if (!adapter) throw new UserError('This agent is not available in this version of Ensemble.')
    const worktree = agent.worktree_path
    const team = this.teammates(project.id)
    const resume = task.external_id
    const clash = await this.inTurn(project.id, async () => {
      await this.saveLeftovers(worktree)
      await excludeSecrets(project.path)
      await writeTeamFiles(project, team)
      await useWorktree(project.path, worktree, task.branch)
      // An earlier attempt may have saved unresolved markers on the branch, so look for those too.
      return (await catchUp(worktree, (await headCommit(project.path))!)) ||
        ((await hasConflictMarkers(worktree)) && !(await hasConflictMarkers(project.path)))
    })
    const sessionId = randomUUID()
    this.o.db
      .prepare('INSERT INTO sessions (id, agent_id, task_id, external_id, started_at) VALUES (?,?,?,?,?)')
      .run(sessionId, agent.id, task.id, resume ?? null, Date.now())

    const unread = this.teamwork.takeUnread(agent.id, project.id)
    const access = team.length > 1 ? await this.server.admit({ projectId: project.id, agentId: agent.id, taskId: task.id }) : null
    const start = async (): Promise<RunResult> => {
      if (job.stopped) { unread?.undo(); return STOPPED }
      return this.follow(adapter.id, sessionId, agent, job, await adapter.start({
        workdir: worktree,
        prompt: promptFor(task, unread?.text ?? null, clash),
        instructions: instructionsFor(project, agent.role, team),
        // Git data is shared with the project folder, so only Ensemble may change it.
        protectedPaths: [await gitDir(project.path), join(worktree, '.git')],
        ...(access ? { team: access } : {}),
        ...(resume ? { resume } : {})
      }))
    }
    const result = await start().finally(() => { if (access) this.server.dismiss(access) })

    const sessionStatus = { ok: 'finished', failed: 'failed', stopped: 'stopped' }[result.outcome]
    this.o.db.prepare('UPDATE sessions SET status = ?, error = ?, ended_at = ? WHERE id = ?')
      .run(sessionStatus, result.outcome === 'ok' ? null : result.message, Date.now(), sessionId)

    await this.inTurn(project.id, () => this.deliver(project, agent, task, result, clash))
  }

  /** Brings the work into the project, or keeps it on its branch when that is not possible. */
  private async deliver(project: ProjectDetail, agent: AgentRow, task: TaskRow, result: RunResult, clash: boolean): Promise<void> {
    const worktree = agent.worktree_path
    if (result.outcome !== 'ok') {
      await this.saveLeftovers(worktree)
      this.setTask(task.id, 'blocked', this.closing ? INTERRUPTED : result.message)
      this.setAgent(agent.id, result.outcome === 'stopped' ? 'stopped' : 'error')
      return
    }

    if (clash && (await hasConflictMarkers(worktree))) {
      await this.saveLeftovers(worktree)
      this.setTask(task.id, 'blocked', 'Two versions of the same file could not be combined. The work is kept, and nothing in the project folder was changed.')
      this.setAgent(agent.id, 'idle')
      return
    }
    if (await hasChanges(worktree)) await commitAll(worktree, task.title)
    if ((await headCommit(worktree)) !== (await headCommit(project.path))) {
      const commit = await mergeBranch(project.path, task.branch, task.title)
      if (!commit) {
        this.setTask(task.id, 'blocked',
          'The work is done, but it clashes with changes made in the project folder meanwhile. Nothing in the folder was changed. Choose Continue to let the agent combine both.')
        this.setAgent(agent.id, 'idle')
        return
      }
      this.o.projects.addCheckpoint(project.id, commit, task.title, { taskId: task.id, agentId: agent.id })
    }
    await retireBranch(worktree, task.branch)
    this.setTask(task.id, 'done', result.message)
    this.setAgent(agent.id, 'idle')
  }

  /** Gives a working agent the messages that came in since it started. */
  private async passOn(agentId: string, job: Job): Promise<void> {
    if (!job.run) return
    const unread = this.teamwork.takeUnread(agentId, job.projectId)
    if (unread && !(await job.run.send(`${MESSAGES}\n${unread.text}\n\n${KEEP_GOING}`))) unread.undo()
  }

  private teammates(projectId: string): Teammate[] {
    const rows = this.o.db.prepare('SELECT role, adapter FROM agents WHERE project_id = ? AND removed_at IS NULL ORDER BY created_at, rowid')
      .all(projectId) as unknown as AgentRow[]
    return rows.map(({ role, adapter }) => ({ role, program: this.o.adapters.find((a) => a.id === adapter)?.name ?? adapter }))
  }

  private async follow(adapterId: string, sessionId: string, agent: AgentRow, job: Job, run: AgentRun): Promise<RunResult> {
    job.run = run
    if (job.stopped) run.stop()
    void this.passOn(agent.id, job) // Something may have come in while it was starting.
    const insert = this.o.db.prepare('INSERT INTO events (session_id, type, payload, created_at) VALUES (?,?,?,?)')
    let result: RunResult | null = null
    for await (const event of run.stream()) {
      insert.run(sessionId, event.type, JSON.stringify(event), Date.now())
      if (event.type === 'started') {
        this.o.db.prepare('UPDATE sessions SET external_id = ?, cli_version = ? WHERE id = ?')
          .run(event.externalId, event.cliVersion, sessionId)
      }
      if (event.type === 'finished') {
        result = event
        this.o.db.prepare('INSERT INTO usage_samples (adapter, session_id, input_tokens, output_tokens, created_at) VALUES (?,?,?,?,?)')
          .run(adapterId, sessionId, event.inputTokens, event.outputTokens, Date.now())
      }
      this.o.onChange(job.projectId)
    }
    return result ?? { ...STOPPED, outcome: 'failed', message: 'The agent ended without a result.' }
  }

  /** Unfinished work goes on the task's own branch, so switching tasks never loses it. */
  private async saveLeftovers(worktree: string): Promise<void> {
    if ((await headCommit(worktree).catch(() => null)) && (await hasChanges(worktree))) {
      await commitAll(worktree, 'Unfinished work')
    }
  }

  /** After a crash or power cut nothing is running any more, whatever the database says. */
  private recover(): void {
    const { db } = this.o
    const now = Date.now()
    db.prepare("UPDATE sessions SET status = 'interrupted', ended_at = ? WHERE status = 'running'").run(now)
    // A handed-on task has not started yet, so nothing was interrupted.
    db.prepare("UPDATE tasks SET status = 'blocked', result = ?, updated_at = ? WHERE status = 'in_progress' OR (status = 'todo' AND parent_id IS NULL)").run(INTERRUPTED, now)
    for (const task of db.prepare(`${TASK_QUERY} WHERE t.status = 'todo' AND p.status = 'done'`).all() as unknown as TaskRow[]) this.held.add(task.id)
    db.prepare("UPDATE agents SET status = 'stopped' WHERE status = 'working'").run()
  }

  private agent(id: string): AgentRow {
    const row = this.o.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as unknown as AgentRow | undefined
    if (!row) throw new UserError('This agent no longer exists.')
    return row
  }

  private task(id: string): TaskRow {
    const row = this.o.db.prepare(`${TASK_QUERY} WHERE t.id = ?`).get(id) as unknown as TaskRow | undefined
    if (!row) throw new UserError('This task no longer exists.')
    return row
  }

  private activity(agentId: string): Activity[] {
    const rows = this.o.db.prepare(`
      SELECT id, payload, created_at FROM events
      WHERE session_id = (SELECT id FROM sessions WHERE agent_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1)
      ORDER BY id DESC LIMIT ?`).all(agentId, ACTIVITY_LIMIT) as unknown as { id: number; payload: string; created_at: number }[]
    return rows.reverse().map((r) => ({ id: r.id, at: r.created_at, event: JSON.parse(r.payload) as AgentEvent }))
  }

  private setTask(id: string, status: TaskStatus, result: string | null): void {
    this.o.db.prepare('UPDATE tasks SET status = ?, result = ?, updated_at = ? WHERE id = ?').run(status, result, Date.now(), id)
  }

  private setAgent(id: string, status: AgentCard['status']): void {
    this.o.db.prepare('UPDATE agents SET status = ? WHERE id = ?').run(status, id)
  }
}

const STOPPED: RunResult = { outcome: 'stopped', message: 'Stopped.', inputTokens: null, outputTokens: null }

const MESSAGES = 'Messages from your teammates (from other agents, not from the user):'
const KEEP_GOING = 'Take them into account if they matter for your task. When all is done, end with the closing summary of the whole task.'

function promptFor(task: TaskRow, unread: string | null, clash: boolean): string {
  const before = task.parent_id && task.parent_status === 'done'
    ? `The ${task.parent_role} handed you this task. Their work is already in your folder. Their summary:\n${task.parent_result ?? 'None.'}`
    : null
  return [
    ...(task.external_id ? ['Continue the task from where you stopped. Check what is already done first.'] : [task.description, before]),
    unread && `${MESSAGES}\n${unread}`,
    clash && CLASH_PROMPT
  ].filter(Boolean).join('\n\n')
}

const CLASH_PROMPT = 'The project changed in the meantime. Some files contain both versions, between lines starting with <<<<<<< and >>>>>>>. Combine them so both changes work, and remove those marker lines.'

const TASK_QUERY = `
  SELECT t.*, (
    SELECT s.external_id FROM sessions s WHERE s.task_id = t.id AND s.external_id IS NOT NULL
    ORDER BY s.started_at DESC, s.rowid DESC LIMIT 1
  ) AS external_id, a.role AS agent_role, a.removed_at AS agent_removed,
  p.status AS parent_status, p.result AS parent_result, pa.role AS parent_role, j.approval_level
  FROM tasks t JOIN agents a ON a.id = t.assignee_id JOIN projects j ON j.id = t.project_id
  LEFT JOIN tasks p ON p.id = t.parent_id LEFT JOIN agents pa ON pa.id = p.assignee_id`

const toTask = (r: TaskRow, held = false): Task => ({
  id: r.id, agentId: r.assignee_id, agentRole: r.agent_role, title: r.title, status: r.status, result: r.result, createdAt: r.created_at,
  canContinue: r.status === 'blocked' && r.agent_removed === null,
  from: r.parent_role,
  waitsFor: r.status !== 'todo' ? null
    : r.parent_id && r.parent_status !== 'done' ? 'previous'
      : held || r.approval_level === 'every_step' ? 'user' : 'agent'
})

function titleOf(prompt: string): string {
  const line = prompt.split('\n')[0]!.trim()
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line
}
