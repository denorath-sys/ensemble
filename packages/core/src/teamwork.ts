import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Refusal, type TeamTools } from '@ensemble/mcp-server'
import type { ProjectStore } from './projects'
import type { Message, TaskStatus } from './types'

/** An agent during one run. */
export interface Member { projectId: string; agentId: string; taskId: string }

interface Options {
  db: DatabaseSync
  projects: ProjectStore
  /** Gives a working agent its new messages. */
  onMessage: (projectId: string) => void
  onChange: (projectId: string) => void
}

interface Person { id: string; role: string }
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

  async handOffTask(who: Member, { to, title, instructions }: { to: string; title: string; instructions: string }): Promise<string> {
    const person = this.find(who, to)
    if (person.id === who.agentId) throw new Refusal('That is your own role. Do it as part of your current task.')
    const { db } = this.o
    if (db.prepare('SELECT 1 FROM tasks WHERE parent_id = ? AND assignee_id = ? AND title = ?').get(who.taskId, person.id, title)) {
      return `The ${person.role} already has this task from you.`
    }
    const { count } = db.prepare(`
      WITH RECURSIVE up(id, parent_id) AS (
        SELECT id, parent_id FROM tasks WHERE id = ? UNION SELECT t.id, t.parent_id FROM tasks t JOIN up ON t.id = up.parent_id
      ), down(id) AS (
        SELECT id FROM up WHERE parent_id IS NULL UNION SELECT t.id FROM tasks t JOIN down ON t.parent_id = down.id
      ) SELECT COUNT(*) - 1 AS count FROM down`).get(who.taskId) as { count: number }
    if (count >= MAX_HANDOFFS) {
      throw new Refusal('This request was already handed on many times, so nothing more can be added. Finish your part and tell the user what is left.')
    }
    const id = randomUUID()
    const now = Date.now()
    db.prepare(`INSERT INTO tasks (id, project_id, parent_id, title, description, status, assignee_id, branch, created_at, updated_at)
                VALUES (?,?,?,?,?,'todo',?,?,?,?)`)
      .run(id, who.projectId, who.taskId, title, instructions, person.id, branchOf(id), now, now)
    this.o.onChange(who.projectId)
    return this.o.projects.get(who.projectId).approvalLevel === 'every_step'
      ? `The ${person.role} has the task. After you finish, the user decides when it starts.`
      : `The ${person.role} has the task and starts after you finish. Do not wait for it.`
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
