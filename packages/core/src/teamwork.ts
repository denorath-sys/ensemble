import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Refusal, type ExtraTool, type HandOff, type TeamTools } from '@ensemble/mcp-server'
import type { Connectors } from './connectors'
import { Order, type Step } from './order'
import type { ProjectStore } from './projects'
import type { Questions } from './questions'
import type { Message, TaskStatus } from './types'

/** An agent during one run. */
export interface Member { projectId: string; agentId: string; taskId: string }

interface Options {
  db: DatabaseSync
  projects: ProjectStore
  questions: Questions
  connectors: Connectors | null
  /** Gives a working agent its new messages. */
  onMessage: (projectId: string) => void
  onChange: (projectId: string) => void
}

interface Person { id: string; role: string }
interface Handed extends Step { title: string; agentId: string }
interface MessageRow { id: number; sender_id: string | null; sender: string | null; recipient: string | null; body: string; created_at: number }

/** Without a limit, two agents could keep each other busy until the plans are empty. */
export const MAX_HANDOFFS = 10
const RECENT = 20
const SHOWN = 100

/** What agents can do together: messages, and tasks they hand to each other. */
export class Teamwork implements TeamTools<Member> {
  private readonly o: Options

  constructor(options: Options) {
    this.o = options
  }

  async postMessage(who: Member, { to, text }: { to: string; text: string }): Promise<string> {
    const everyone = /^(everyone|everybody|all|team)$/i.test(to.trim())
    const person = everyone ? null : this.find(who, to)
    const { db } = this.o
    // Some models repeat a call they are not sure about.
    const sent = db.prepare('SELECT 1 FROM messages WHERE task_id = ? AND sender_id = ? AND recipient_id IS ? AND body = ?')
      .get(who.taskId, who.agentId, person?.id ?? null, text)
    if (sent) return 'You already sent this message.'
    db.prepare('INSERT INTO messages (project_id, sender_id, recipient_id, task_id, body, created_at) VALUES (?,?,?,?,?,?)')
      .run(who.projectId, who.agentId, person?.id ?? null, who.taskId, text, Date.now())
    this.o.onMessage(who.projectId)
    this.o.onChange(who.projectId)
    return `Sent to ${person ? `the ${person.role}` : 'everyone'}. Do not wait for an answer: go on with your task.`
  }

  async readMessages(who: Member): Promise<string> {
    const rows = this.rows(RECENT, 'm.project_id = ? AND (m.sender_id = ? OR m.recipient_id = ? OR m.recipient_id IS NULL)', who.projectId, who.agentId, who.agentId)
    this.markRead(who.agentId, rows.at(-1)?.id)
    if (rows.length === 0) return 'No messages yet.'
    return rows.map((m) => `- ${m.sender_id === who.agentId ? 'You' : nameOf(m.sender)} to ${m.recipient ?? 'everyone'}: ${m.body}`).join('\n')
  }

  async listTasks(who: Member): Promise<string> {
    const tasks = this.o.db.prepare(`
      SELECT * FROM (SELECT t.rowid AS n, t.id, t.title, t.status, t.result, a.role FROM tasks t JOIN agents a ON a.id = t.assignee_id
      WHERE t.project_id = ? ORDER BY t.created_at DESC, n DESC LIMIT ?) ORDER BY n`)
      .all(who.projectId, RECENT) as unknown as { id: string; title: string; status: TaskStatus; result: string | null; role: string }[]
    const you = (id: string) => (id === who.agentId ? ' (you)' : '')
    return [
      `Team: ${this.people(who.projectId).map((p) => p.role + you(p.id)).join(', ')}`,
      'Tasks, oldest first:',
      ...tasks.map((t) => {
        const result = t.status === 'done' && t.result ? ` Result: ${short(t.result, 300)}` : ''
        return `- [${t.status.replace('_', ' ')}] ${t.role}: ${t.title}${t.id === who.taskId ? ' (your task now)' : ''}${result}`
      })
    ].join('\n')
  }

  async handOffTask(who: Member, { to, title, instructions, after }: HandOff): Promise<string> {
    const person = this.find(who, to)
    if (person.id === who.agentId) throw new Refusal('That is your own role. Do it as part of your current task.')
    const { db } = this.o
    const steps = this.handed(who.projectId)
    const order = new Order(steps)
    const mine = steps.find((s) => s.id === who.taskId)!
    if (steps.some((s) => s.parentId === who.taskId && s.agentId === person.id && s.title === title && s.status === 'todo')) {
      return `The ${person.role} already has this task from you.`
    }
    const others = order.below(order.requestOf(mine))
    const needs = after.flatMap((wanted) => {
      const same = (s: Handed) => s.title.toLowerCase() === wanted.trim().toLowerCase()
      const found = others.findLast((s) => same(s) && s.status !== 'cancelled')
      // Waiting for a task that this one comes out of would never end.
      if (found && !order.below(found.id).includes(mine) && found !== mine) return [found.id]
      if (found || same(mine)) return []
      throw new Refusal(`There is no task “${wanted}” in this request. Hand that one off first, and use its exact title.`)
    })
    if (others.length >= MAX_HANDOFFS) {
      throw new Refusal('This request was already handed on many times, so nothing more can be added. Finish your part and tell the user what is left.')
    }
    const id = randomUUID()
    const now = Date.now()
    db.prepare(`INSERT INTO tasks (id, project_id, parent_id, needs, title, description, status, assignee_id, branch, created_at, updated_at)
                VALUES (?,?,?,?,?,?,'todo',?,?,?,?)`)
      .run(id, who.projectId, who.taskId, JSON.stringify(needs), title, instructions, person.id, branchOf(id), now, now)
    this.o.onChange(who.projectId)
    return this.o.projects.get(who.projectId).approvalLevel === 'every_step'
      ? `The ${person.role} has the task. After you finish, the user decides when it starts.`
      : `The ${person.role} has the task and starts after you finish. Do not wait for it.`
  }

  async askUser(who: Member, { question, options }: { question: string; options: string[] }): Promise<string> {
    if (this.o.projects.get(who.projectId).approvalLevel === 'auto') {
      throw new Refusal('The user does not want to be asked. Choose a sensible option and mention it in your closing summary.')
    }
    this.o.questions.ask(who, question, options)
    this.o.onChange(who.projectId)
    return 'The user has your question. End your turn now with one short sentence. You are continued with the answer, so do not guess it.'
  }

  async extraTools(): Promise<ExtraTool[]> {
    return (await this.o.connectors?.tools()) ?? []
  }

  /** A paid use waits for the user's OK, unless they chose not to be asked for this connector. */
  async useTool(who: Member, name: string, args: Record<string, unknown>): Promise<string> {
    const connectors = this.o.connectors
    if (!connectors) throw new Refusal('That tool is not available.')
    const { tool, preset, ask } = await connectors.lookUp(name)
    if (!tool.paid || !ask) return connectors.call(name, args, this.folderOf(who))
    const price = await connectors.estimate(name, args)
    this.o.questions.askToPay(who, await connectors.describe(name, args), { tool: name, args, cost: price ? `${preset.cost} ${price}` : preset.cost })
    this.o.onChange(who.projectId)
    return 'This uses the user’s paid credits, so the user approves it first. End your turn now with one short sentence. You are continued with the result.'
  }

  folderOf(who: { agentId: string }): string {
    return (this.o.db.prepare('SELECT worktree_path FROM agents WHERE id = ?').get(who.agentId) as { worktree_path: string }).worktree_path
  }

  /** Something the whole team should know from the user. */
  tellEveryone(projectId: string, text: string): void {
    this.o.db.prepare('INSERT INTO messages (project_id, body, created_at) VALUES (?,?,?)').run(projectId, text, Date.now())
  }

  /** Messages this agent has not seen, oldest first. They count as seen from now on, unless `undo` is called. */
  takeUnread(agentId: string, projectId: string): { text: string; undo: () => void } | null {
    const { read_up_to: seen } = this.o.db.prepare('SELECT read_up_to FROM agents WHERE id = ?').get(agentId) as { read_up_to: number }
    const rows = this.rows(SHOWN, 'm.project_id = ? AND m.id > ? AND m.sender_id IS NOT ? AND (m.recipient_id = ? OR m.recipient_id IS NULL)', projectId, seen, agentId, agentId)
    if (rows.length === 0) return null
    this.markRead(agentId, rows.at(-1)!.id)
    return {
      text: rows.map((m) => `- ${nameOf(m.sender)}: ${m.body}`).join('\n'),
      undo: () => { this.o.db.prepare('UPDATE agents SET read_up_to = ? WHERE id = ?').run(seen, agentId) }
    }
  }

  messages(projectId: string): Message[] {
    return this.rows(SHOWN, 'm.project_id = ?', projectId)
      .map((m) => ({ id: m.id, from: m.sender, to: m.recipient, text: m.body, createdAt: m.created_at }))
  }

  private handed(projectId: string): Handed[] {
    const rows = this.o.db.prepare('SELECT id, parent_id, needs, status, title, assignee_id FROM tasks WHERE project_id = ? ORDER BY created_at, rowid')
      .all(projectId) as unknown as { id: string; parent_id: string | null; needs: string; status: TaskStatus; title: string; assignee_id: string }[]
    return rows.map((r) => ({
      id: r.id, parentId: r.parent_id, needs: JSON.parse(r.needs) as string[], status: r.status, halted: false, title: r.title, agentId: r.assignee_id
    }))
  }

  private rows(limit: number, where: string, ...values: (string | number)[]): MessageRow[] {
    return this.o.db.prepare(`
      SELECT * FROM (
        SELECT m.id, m.sender_id, s.role AS sender, r.role AS recipient, m.body, m.created_at FROM messages m
        LEFT JOIN agents s ON s.id = m.sender_id LEFT JOIN agents r ON r.id = m.recipient_id
        WHERE ${where} ORDER BY m.id DESC LIMIT ?
      ) ORDER BY id`).all(...values, limit) as unknown as MessageRow[]
  }

  private markRead(agentId: string, messageId: number | undefined): void {
    if (messageId) this.o.db.prepare('UPDATE agents SET read_up_to = max(read_up_to, ?) WHERE id = ?').run(messageId, agentId)
  }

  private people(projectId: string): Person[] {
    return this.o.db.prepare('SELECT id, role FROM agents WHERE project_id = ? AND removed_at IS NULL ORDER BY created_at, rowid').all(projectId) as unknown as Person[]
  }

  private find(who: Member, role: string): Person {
    const wanted = role.trim().replace(/^the /i, '').toLowerCase()
    const people = this.people(who.projectId)
    const person = people.find((p) => p.role.toLowerCase() === wanted)
    if (person) return person
    const others = people.filter((p) => p.id !== who.agentId).map((p) => p.role)
    throw new Refusal(`There is no “${role}” in the team. Your teammates: ${others.join(', ') || 'nobody yet'}.`)
  }
}

export const branchOf = (taskId: string): string => `ensemble/task-${taskId.slice(0, 8)}`

const nameOf = (role: string | null): string => role ?? 'The user'
const short = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)
