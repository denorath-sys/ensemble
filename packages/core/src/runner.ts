import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentAdapter, AgentEvent, AgentRun, RunResult } from '@ensemble/adapters/types'
import { TeamServer } from '@ensemble/mcp-server'
import {
  catchUp, commitAll, excludeSecrets, gitDir, hasChanges, hasConflictMarkers, headCommit, mergeBranch,
  removeWorktree, restore, retireBranch, useWorktree
} from './git'
import type { Attachments, Given } from './attachments'
import { MEDIA, type Connectors } from './connectors'
import { Estimates } from './estimates'
import { instructionsFor, writeTeamFiles, type Teammate } from './instructions'
import { Order, type Step } from './order'
import type { ProjectStore } from './projects'
import { passedOn, promptFor, type Report } from './prompts'
import { APPROVE, Questions } from './questions'
import { branchOf, Teamwork, type Member } from './teamwork'
import {
  UserError,
  type Activity, type AddAgentInput, type Estimate, type AgentCard, type ApprovalLevel, type ProjectDetail, type StartTaskInput, type StartTaskResult,
  type Task, type TaskStatus, type Team
} from './types'

interface AgentRow { id: string; project_id: string; adapter: string; role: string; status: AgentCard['status']; worktree_path: string; is_manager: 0 | 1; removed_at: number | null }
interface TaskRow {
  id: string; project_id: string; title: string; description: string; status: TaskStatus
  assignee_id: string; result: string | null; branch: string; created_at: number; external_id: string | null
  agent_role: string; agent_removed: number | null; parent_id: string | null; needs: string
  parent_role: string | null; parent_result: string | null; approval_level: ApprovalLevel
  /** How the latest run ended. */
  session_status: string | null
  /** Questions without an answer, and answers the agent has not read. */
  asked: number; answered: number
}
/** A task together with what the order of the tasks depends on. */
type TaskStep = Step & { row: TaskRow }

interface Options {
  db: DatabaseSync
  projects: ProjectStore
  adapters: AgentAdapter[]
  /** Agents work here, outside the project folders. */
  worktreeRoot: string
  /** Called whenever something about a project's team changed. */
  onChange: (projectId: string) => void
  /** Called while an agent writes a message, with the message as far as it has come. Empty when it starts on a task. */
  onTyping?: (agentId: string, text: string) => void
  /** How long an agent may go without any sign of life, in milliseconds. */
  quietLimit?: number
  /** Tools that bill per use, such as ElevenLabs. */
  connectors?: Connectors
  /** Files the user gives along with tasks. */
  attachments?: Attachments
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
/** Slow models can write one long file for minutes without a word. */
const QUIET_LIMIT = 15 * 60_000
const INTERRUPTED = 'Ensemble was closed while this was running.'

/** Gives tasks to agents, records what they do, and brings finished work into the project. */
export class TaskRunner {
  private readonly o: Options
  /** Agents with a run being prepared, going on, or being merged. */
  private readonly active = new Map<string, Job>()
  /** The last git operation of each project. They take turns. */
  private readonly turns = new Map<string, Promise<unknown>>()
  private readonly questions: Questions
  private readonly estimates: Estimates
  private readonly teamwork: Teamwork
  private readonly server: TeamServer<Member>
  /** Tasks that were next when the app closed. Opening the app must not start work by itself. */
  private readonly held = new Set<string>()
  private closing = false
  /** Paid uses the user approved that are running now. */
  private readonly paying = new Set<string>()

  constructor(options: Options) {
    this.o = options
    this.questions = new Questions(options.db)
    this.estimates = new Estimates(options.db)
    this.teamwork = new Teamwork({
      db: options.db, projects: options.projects, questions: this.questions, connectors: options.connectors ?? null, onChange: options.onChange,
      onMessage: (projectId) => {
        for (const [agentId, job] of this.active) if (job.projectId === projectId) void this.passOn(agentId, job)
      }
    })
    this.server = new TeamServer(this.teamwork)
    this.recover()
  }

  get busy(): boolean { return this.active.size > 0 }

  /** Per agent program: what one task usually takes from its plan. */
  estimate(): Record<string, Estimate> { return this.estimates.all() }

  team(projectId: string): Team {
    const { db } = this.o
    const agents = db.prepare('SELECT * FROM agents WHERE project_id = ? AND removed_at IS NULL ORDER BY created_at, rowid').all(projectId) as unknown as AgentRow[]
    const { steps, order } = this.plan(projectId)
    const attached = this.o.attachments?.ofProject(projectId)
    const delivered = new Set((db.prepare('SELECT DISTINCT task_id FROM checkpoints WHERE project_id = ? AND task_id IS NOT NULL').all(projectId) as { task_id: string }[]).map((r) => r.task_id))
    const asking = new Set(steps.filter((s) => s.row.asked > 0).map((s) => s.row.assignee_id))
    return {
      agents: agents.map((a) => ({
        id: a.id, adapter: a.adapter, role: a.role, isManager: a.is_manager === 1,
        status: a.status !== 'working' && asking.has(a.id) ? 'waiting' : a.status, activity: this.activity(a.id)
      })),
      tasks: steps.map((s) => ({ ...this.view(s, order), attachments: attached?.get(s.id) ?? [], delivered: delivered.has(s.id) })).reverse(),
      questions: this.questions.open(projectId),
      messages: this.teamwork.messages(projectId)
    }
  }

  addAgent({ projectId, adapter, role, manager = false }: AddAgentInput): void {
    const name = role.trim()
    if (!name) throw new UserError('Give the agent a role, such as Coder.')
    if (name.length > 40) throw new UserError('Keep the role under 40 characters.')
    if (!this.o.adapters.some((a) => a.id === adapter)) throw new UserError('Choose an agent first.')
    this.o.projects.get(projectId)
    const { agents } = this.team(projectId)
    if (manager && agents.some((a) => a.isManager)) throw new UserError('This team already has a manager.')
    if (agents.some((a) => a.role.toLowerCase() === name.toLowerCase())) throw new UserError(`There is already a ${name} in this team.`)
    const id = randomUUID()
    this.o.db
      .prepare(`INSERT INTO agents (id, project_id, adapter, role, is_manager, worktree_path, created_at, read_up_to)
                VALUES (?,?,?,?,?,?,?, (SELECT COALESCE(MAX(id), 0) FROM messages))`)
      .run(id, projectId, adapter, name, manager ? 1 : 0, join(this.o.worktreeRoot, projectId, id), Date.now())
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
    this.o.db.prepare('UPDATE agents SET removed_at = ?, is_manager = 0 WHERE id = ?').run(Date.now(), agentId)
    const { steps, order } = this.plan(project.id)
    for (const step of steps.filter((s) => s.row.assignee_id === agentId)) {
      this.questions.drop(step.id)
      if (step.status === 'todo' || step.status === 'in_review') this.cancel(step, order, `The ${agent.role} left the team.`)
    }
    this.startWaiting() // The manager may have waited for one of these.
    this.o.onChange(project.id)
  }

  /** Which program an agent, or the agent of a task, runs on. */
  adapterOf(target: { agentId: string } | { taskId: string }): string {
    return this.agent('agentId' in target ? target.agentId : this.task(target.taskId).assignee_id).adapter
  }

  async startTask(input: StartTaskInput): Promise<StartTaskResult> {
    const prompt = input.prompt.trim()
    if (!prompt) throw new UserError('Describe the task first.')
    const files = input.attachments ?? []
    this.o.attachments?.check(files)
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
    this.o.attachments?.give(files, { taskId: id })
    this.launch(project, agent, this.task(id))
    return { status: 'started' }
  }

  /** Picks up a stopped, interrupted or failed task where it was left, or starts a waiting one right away. */
  async continueTask(taskId: string): Promise<void> {
    const task = this.task(taskId)
    const { order } = this.plan(task.project_id)
    if (task.status !== 'todo' && !this.view(toStep(task), order).canContinue) throw new UserError('This task cannot be continued.')
    const agent = this.agent(task.assignee_id)
    this.launch(this.ready(agent), agent, task)
  }

  /** Drops a task that is waiting or not finished, and what would have followed on it. Its work so far stays on its branch. */
  cancelTask(taskId: string): void {
    const task = this.task(taskId)
    if (task.status !== 'todo' && task.status !== 'blocked') throw new UserError('This task has already started.')
    this.questions.drop(taskId)
    this.cancel(toStep(task), this.plan(task.project_id).order, null)
    this.startWaiting() // The manager may have waited for it.
    this.o.onChange(task.project_id)
  }

  /** Gives an agent the user's answer, and lets it go on as soon as it is free. */
  async answerQuestion(questionId: string, answer: string): Promise<void> {
    const paid = this.questions.paidUse(questionId)
    if (paid) answer = await this.pay(questionId, paid, answer === APPROVE)
    const task = this.task(this.questions.answer(questionId, answer))
    const agent = this.agent(task.assignee_id)
    const free = !this.closing && !this.active.has(agent.id) && this.active.size < MAX_WORKING
    if (free && task.status === 'blocked' && task.asked === 0 && agent.removed_at === null) {
      const project = this.o.projects.get(task.project_id)
      if (!project.missing) this.launch(project, agent, task)
    }
    this.o.onChange(task.project_id)
  }

  /**
   * Runs a paid use the user approved. The agent may be on another task meanwhile, so files
   * wait in a folder of their own until this task goes on.
   */
  private async pay(questionId: string, paid: NonNullable<ReturnType<Questions['paidUse']>>, approved: boolean): Promise<string> {
    if (!approved) return 'The user said no to this. Continue without it, and mention it in your closing summary.'
    const { connectors } = this.o
    if (!connectors) throw new UserError('Connectors are not available.')
    if (this.paying.has(questionId)) throw new UserError('This is already being done.')
    this.paying.add(questionId)
    try {
      return `The user approved it. ${await connectors.call(paid.tool, paid.args, this.heldFor(paid.taskId))}`
    } catch (error) {
      return `The user approved it, but it did not work: ${error instanceof Error ? error.message : String(error)}. Continue without it.`
    } finally {
      this.paying.delete(questionId)
    }
  }

  private heldFor(taskId: string): string {
    return join(this.o.worktreeRoot, 'held', taskId)
  }

  /** Starts everything whose turn has come and whose agent is free. */
  startWaiting(): void {
    const open = this.o.db.prepare("SELECT DISTINCT project_id FROM tasks WHERE status IN ('todo','blocked','in_review')").all() as { project_id: string }[]
    for (const { project_id: projectId } of open) {
      const project = this.o.projects.get(projectId)
      if (project.missing) continue
      const { steps, order } = this.plan(projectId)
      for (const step of steps) {
        if (this.closing || this.active.size >= MAX_WORKING) return
        if (!this.held.has(step.id) && !this.active.has(step.row.assignee_id) && isNext(step, order)) {
          this.launch(project, this.agent(step.row.assignee_id), step.row)
        }
      }
    }
  }

  /** Stops a task. For a request the team is working on, stops everything that belongs to it. */
  stopTask(taskId: string): void {
    const task = this.task(taskId)
    const stop = (id: string) => {
      const job = [...this.active.values()].find((j) => j.taskId === id)
      if (!job) return
      job.stopped = true
      job.run?.stop()
    }
    if (task.status === 'in_review') {
      for (const step of this.plan(task.project_id).order.below(taskId)) {
        this.questions.drop(step.id)
        if (step.status === 'todo') this.setTask(step.id, 'cancelled', null)
        if (step.status === 'in_review') this.setTask(step.id, 'blocked', STOPPED.message)
        stop(step.id)
      }
      this.setTask(taskId, 'blocked', STOPPED.message)
      this.o.onChange(task.project_id)
    }
    stop(taskId)
  }

  /** Makes the project look like it did at a checkpoint. This adds a checkpoint, so it can be undone. */
  async goBack(projectId: string, checkpointId: string): Promise<void> {
    const project = this.o.projects.get(projectId)
    if (project.missing) throw new UserError('The project folder could not be found.')
    const target = project.checkpoints.find((c) => c.id === checkpointId)
    if (!target) throw new UserError('This checkpoint no longer exists.')
    const idle = () => {
      if (this.closing) throw new UserError('Ensemble is closing.')
      if ([...this.active.values()].some((j) => j.projectId === projectId)) throw new UserError('Stop the running tasks first.')
    }
    idle()
    await this.inTurn(projectId, async () => {
      await this.saveUserChanges(project, true)
      idle() // Something may have started meanwhile.
      const label = `Back to “${target.label}”`
      const commit = await restore(project.path, target.commitSha, label)
      if (!commit) throw new UserError('The project already looks like that.')
      this.o.projects.addCheckpoint(projectId, commit, label)
      this.teamwork.tellEveryone(projectId, `I set the project to how it was at “${target.label}”. The files may differ from what you remember, so look at them again.`)
    }).finally(() => this.o.onChange(projectId))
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
    if (task.status === 'in_review') {
      // The manager hands these out again if they still matter.
      const { order } = this.plan(project.id)
      for (const step of order.below(task.id)) {
        if (step.status === 'todo' && !order.canMove(step)) this.setTask(step.id, 'cancelled', 'A task it needed was not finished.')
      }
    }
    this.questions.drop(task.id)
    this.active.set(agent.id, job)
    this.held.delete(task.id)
    this.setTask(task.id, 'in_progress', null)
    this.setAgent(agent.id, 'working')
    this.o.onTyping?.(agent.id, '')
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
    let again = await this.attempt(project, agent, task, job, true)
    while (again && !job.stopped) {
      job.run = null
      this.setTask(task.id, 'in_progress', null)
      again = await this.attempt(project, agent, this.task(task.id), job, false)
    }
    if (again) this.setAgent(agent.id, 'stopped')
  }

  /** One run of the agent. Returns true when it should go on right away. */
  private async attempt(project: ProjectDetail, agent: AgentRow, task: TaskRow, job: Job, first: boolean): Promise<boolean> {
    const adapter = this.o.adapters.find((a) => a.id === agent.adapter)
    if (!adapter) throw new UserError('This agent is not available in this version of Ensemble.')
    const worktree = agent.worktree_path
    const team = this.teammates(project.id)
    const resume = task.external_id
    let given: Given[] = []
    const clash = await this.inTurn(project.id, async () => {
      await this.saveLeftovers(worktree)
      await excludeSecrets(project.path)
      await writeTeamFiles(project, team)
      await useWorktree(project.path, worktree, task.branch)
      await this.bringHeld(task.id, worktree)
      given = await this.bringAttached(task, worktree)
      // An earlier attempt may have saved unresolved markers on the branch, so look for those too.
      return (await catchUp(worktree, (await headCommit(project.path))!)) ||
        ((await hasConflictMarkers(worktree)) && !(await hasConflictMarkers(project.path)))
    })
    const sessionId = randomUUID()
    this.o.db
      .prepare('INSERT INTO sessions (id, agent_id, task_id, external_id, started_at) VALUES (?,?,?,?,?)')
      .run(sessionId, agent.id, task.id, resume ?? null, Date.now())
    void this.estimates.read(adapter, sessionId)

    const unread = this.teamwork.takeUnread(agent.id, project.id)
    const answers = this.questions.takeAnswers(task.id)
    const offer = { team: team.length > 1, ask: project.approvalLevel !== 'auto', tools: !!this.o.connectors }
    const access = offer.team || offer.ask || offer.tools ? await this.server.admit({ projectId: project.id, agentId: agent.id, taskId: task.id }, offer) : null
    const start = async (): Promise<RunResult> => {
      if (job.stopped) { unread?.undo(); return STOPPED }
      return this.follow(adapter.id, sessionId, agent, job, await adapter.start({
        workdir: worktree,
        prompt: this.promptFor(task, answers?.text ?? null, unread?.text ?? null, clash, given),
        images: resume ? [] : given.filter((g) => g.kind === 'image').map((g) => join(worktree, g.path)),
        instructions: instructionsFor(project, agent.role, team),
        // Git data is shared with the project folder, so only Ensemble may change it.
        protectedPaths: [await gitDir(project.path), join(worktree, '.git')],
        ...(access ? { team: access } : {}),
        ...(resume ? { resume } : {})
      }))
    }
    let read = false
    const result = await start().then((r) => { read = r.outcome === 'ok'; return r }).finally(() => {
      if (access) this.server.dismiss(access)
      if (!read) answers?.undo() // Told again when the task goes on.
    })

    const sessionStatus = { ok: 'finished', failed: 'failed', stopped: 'stopped' }[result.outcome]
    this.o.db.prepare('UPDATE sessions SET status = ?, error = ?, ended_at = ? WHERE id = ?')
      .run(sessionStatus, result.outcome === 'ok' ? null : result.message, Date.now(), sessionId)
    if (result.outcome === 'ok') void this.estimates.read(adapter, sessionId)

    return this.inTurn(project.id, () => this.deliver(project, agent, task, result, clash, first))
  }

  /**
   * Brings the work into the project, or keeps it on its branch when that is not possible.
   * Returns true when the agent should go on right away.
   */
  private async deliver(project: ProjectDetail, agent: AgentRow, task: TaskRow, result: RunResult, clash: boolean, first: boolean): Promise<boolean> {
    const worktree = agent.worktree_path
    if (result.outcome !== 'ok') {
      await this.saveLeftovers(worktree)
      this.setTask(task.id, 'blocked', this.closing ? INTERRUPTED : result.message)
      this.setAgent(agent.id, result.outcome === 'stopped' ? 'stopped' : 'error')
      return false
    }
    const { asked, answered } = this.task(task.id)
    if (asked || answered) {
      await this.saveLeftovers(worktree)
      this.setTask(task.id, 'blocked', result.message)
      if (asked) this.setAgent(agent.id, 'idle')
      return asked === 0
    }

    if (clash && (await hasConflictMarkers(worktree))) {
      await this.saveLeftovers(worktree)
      this.setTask(task.id, 'blocked', 'Two versions of the same file could not be combined. The work is kept, and nothing in the project folder was changed.')
      this.setAgent(agent.id, 'idle')
      return false
    }
    if (await hasChanges(worktree)) await commitAll(worktree, task.title)
    if ((await headCommit(worktree)) !== (await headCommit(project.path))) {
      const commit = await mergeBranch(project.path, task.branch, task.title)
      if (!commit) {
        this.setTask(task.id, 'blocked',
          'The work is done, but it clashes with changes made in the project folder meanwhile. Nothing in the folder was changed. Choose Continue to let the agent combine both.')
        // Teammates who work at the same time often clash, and nobody may be there to press a button.
        if (first && task.parent_id) return true
        this.setAgent(agent.id, 'idle')
        return false
      }
      this.o.projects.addCheckpoint(project.id, commit, task.title, { taskId: task.id, agentId: agent.id })
    }
    await retireBranch(worktree, task.branch)
    const { order } = this.plan(project.id)
    const toCheck = agent.is_manager === 1 && order.below(task.id).some((s) => order.canMove(s))
    this.setTask(task.id, toCheck ? 'in_review' : 'done', result.message)
    this.setAgent(agent.id, 'idle')
    return false
  }

  /** Gives a working agent the messages that came in since it started. */
  private async passOn(agentId: string, job: Job): Promise<void> {
    if (!job.run) return
    const unread = this.teamwork.takeUnread(agentId, job.projectId)
    if (unread && !(await job.run.send(passedOn(unread.text)))) unread.undo()
  }

  private teammates(projectId: string): Teammate[] {
    const rows = this.o.db.prepare('SELECT role, adapter, is_manager FROM agents WHERE project_id = ? AND removed_at IS NULL ORDER BY created_at, rowid')
      .all(projectId) as unknown as AgentRow[]
    return rows.map(({ role, adapter, is_manager }) => ({
      role, program: this.o.adapters.find((a) => a.id === adapter)?.name ?? adapter, isManager: is_manager === 1
    }))
  }

  private async follow(adapterId: string, sessionId: string, agent: AgentRow, job: Job, run: AgentRun): Promise<RunResult> {
    job.run = run
    if (job.stopped) run.stop()
    void this.passOn(agent.id, job) // Something may have come in while it was starting.
    const insert = this.o.db.prepare('INSERT INTO events (session_id, type, payload, created_at) VALUES (?,?,?,?)')
    let result: RunResult | null = null
    let quiet = false
    const limit = this.o.quietLimit ?? QUIET_LIMIT
    const watchdog = setTimeout(() => { quiet = true; run.stop() }, limit)
    try {
      for await (const event of run.stream()) {
        watchdog.refresh()
        if (event.type === 'typing' || event.type === 'text') this.o.onTyping?.(agent.id, event.text)
        if (event.type === 'typing') continue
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
    } finally {
      clearTimeout(watchdog)
    }
    if (quiet && !job.stopped) return { ...STOPPED, ...result, outcome: 'failed', message: `The agent gave no sign of life for ${Math.round(limit / 60_000)} minutes, so it was stopped. The work so far is kept.` }
    return result ?? { ...STOPPED, outcome: 'failed', message: 'The agent ended without a result.' }
  }

  /** Files from paid uses approved while the agent was away. */
  private async bringHeld(taskId: string, worktree: string): Promise<void> {
    const held = this.heldFor(taskId)
    if (!existsSync(join(held, MEDIA))) return
    await cp(join(held, MEDIA), join(worktree, MEDIA), { recursive: true, force: false })
    await rm(held, { recursive: true, force: true })
  }

  /** The user's files belong to the whole request, so everyone who works on a part of it gets them. */
  private async bringAttached(task: TaskRow, worktree: string): Promise<Given[]> {
    const { attachments } = this.o
    if (!attachments) return []
    const request = this.plan(task.project_id).order.requestOf(toStep(task))
    return attachments.bring(attachments.ofProject(task.project_id).get(request) ?? [], worktree)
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
    for (const { id } of db.prepare('SELECT id FROM projects').all() as { id: string }[]) {
      const { steps, order } = this.plan(id)
      for (const step of steps) if (isNext(step, order)) this.held.add(step.id)
    }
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

  /** The tasks of a project, oldest first, and the order they run in. */
  private plan(projectId: string): { steps: TaskStep[]; order: Order<TaskStep> } {
    const rows = this.o.db.prepare(`${TASK_QUERY} WHERE t.project_id = ? ORDER BY t.created_at, t.rowid`).all(projectId) as unknown as TaskRow[]
    const steps = rows.map(toStep)
    return { steps, order: new Order(steps) }
  }

  private view(step: TaskStep, order: Order<TaskStep>): Omit<Task, 'attachments' | 'delivered'> {
    const { row } = step
    const missing = step.status === 'todo' ? order.missing(step) : null
    const held = this.held.has(step.id)
    const waitsFor = (): Task['waitsFor'] => {
      if (missing) return 'previous'
      if (step.status === 'todo') return held || row.approval_level === 'every_step' ? 'user' : 'agent'
      if (step.status === 'blocked') return row.asked ? 'answer' : null
      if (step.status !== 'in_review') return null
      return order.below(step.id).some((s) => order.canMove(s)) ? 'team' : held ? 'user' : 'agent'
    }
    const waits = waitsFor()
    return {
      id: row.id, agentId: row.assignee_id, agentRole: row.agent_role, title: row.title, description: row.description, status: row.status, result: row.result, createdAt: row.created_at,
      requestId: order.requestOf(step), from: row.parent_role, waitsFor: waits,
      after: missing && missing.id !== step.parentId ? missing.row.title : null,
      canContinue: row.agent_removed === null && (step.status === 'blocked' ? waits === null : step.status === 'in_review' && waits === 'user')
    }
  }

  /** Cancels a task and everything that would have followed on it. */
  private cancel(step: TaskStep, order: Order<TaskStep>, why: string | null): void {
    for (const s of [step, ...order.below(step.id).filter((b) => b.status === 'todo')]) this.setTask(s.id, 'cancelled', why)
  }

  private promptFor(task: TaskRow, answers: string | null, messages: string | null, clash: boolean, given: Given[]): string {
    const { steps, order } = this.plan(task.project_id)
    const report = ({ row }: TaskStep): Report => ({ role: row.agent_role, title: row.title, status: row.status, result: row.result })
    const needs = JSON.parse(task.needs) as string[]
    const manages = this.agent(task.assignee_id).is_manager === 1
    return promptFor({
      description: task.description, resumed: task.external_id !== null, answers, messages, clash,
      given: { files: given, own: task.parent_id === null },
      from: task.parent_role === null ? null : { role: task.parent_role, summary: task.parent_result },
      before: steps.filter((s) => needs.includes(s.id) && s.status === 'done').map(report),
      handedOut: manages ? order.below(task.id).filter((s) => s.status !== 'todo').map(report) : []
    })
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

const TASK_QUERY = `
  SELECT t.*, (
    SELECT s.external_id FROM sessions s WHERE s.task_id = t.id AND s.external_id IS NOT NULL
    ORDER BY s.started_at DESC, s.rowid DESC LIMIT 1
  ) AS external_id, (
    SELECT s.status FROM sessions s WHERE s.task_id = t.id ORDER BY s.started_at DESC, s.rowid DESC LIMIT 1
  ) AS session_status,
  (SELECT COUNT(*) FROM approvals q WHERE q.task_id = t.id AND q.status = 'pending') AS asked,
  (SELECT COUNT(*) FROM approvals q WHERE q.task_id = t.id AND q.status = 'answered' AND q.told = 0) AS answered,
  a.role AS agent_role, a.removed_at AS agent_removed,
  p.result AS parent_result, pa.role AS parent_role, j.approval_level
  FROM tasks t JOIN agents a ON a.id = t.assignee_id JOIN projects j ON j.id = t.project_id
  LEFT JOIN tasks p ON p.id = t.parent_id LEFT JOIN agents pa ON pa.id = p.assignee_id`

const toStep = (row: TaskRow): TaskStep => ({
  id: row.id, parentId: row.parent_id, needs: JSON.parse(row.needs) as string[], status: row.status, row,
  halted: row.asked > 0 || row.session_status === 'stopped' || row.session_status === 'interrupted' || hasAnswer(row)
})

/** It stopped to ask, and everything is answered. After a failed run the user decides instead. */
const hasAnswer = (row: TaskRow): boolean => row.answered > 0 && row.asked === 0 && row.session_status === 'finished'

/** Whether nothing but a free agent is missing. */
function isNext(step: TaskStep, order: Order<TaskStep>): boolean {
  switch (step.status) {
    case 'todo': return step.row.approval_level !== 'every_step' && !order.missing(step)
    case 'blocked': return step.row.agent_removed === null && hasAnswer(step.row)
    case 'in_review': return !order.below(step.id).some((s) => order.canMove(s))
    default: return false
  }
}

function titleOf(prompt: string): string {
  const line = prompt.split('\n')[0]!.trim()
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line
}
