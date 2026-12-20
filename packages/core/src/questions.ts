import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Refusal } from '@ensemble/mcp-server'
import { UserError, type Question } from './types'

interface Row { id: string; task_id: string; role: string; title: string; options: string; answer: string | null; created_at: number }

const MAX_OPEN = 3
const MAX_ANSWER = 4000

/**
 * What agents ask the user. A question ends the agent's run, and the answer starts the
 * next one. So nothing has to keep running, however long the user is away.
 */
export class Questions {
  private readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  ask(who: { projectId: string; agentId: string; taskId: string }, question: string, options: string[]): void {
    const open = this.rows("q.status = 'pending' AND q.task_id = ?", who.taskId)
    if (open.some((q) => q.title === question)) return // Some models repeat a call.
    if (open.length >= MAX_OPEN) throw new Refusal('The user already has several questions from you. End your turn and wait for the answers.')
    this.db.prepare(`INSERT INTO approvals (id, project_id, agent_id, task_id, kind, title, options, created_at)
                     VALUES (?,?,?,?,'question',?,?,?)`)
      .run(randomUUID(), who.projectId, who.agentId, who.taskId, question, JSON.stringify([...new Set(options)]), Date.now())
  }

  /** Not answered yet, oldest first. */
  open(projectId: string): Question[] {
    return this.rows("q.status = 'pending' AND q.project_id = ?", projectId).map((q) => ({
      id: q.id, taskId: q.task_id, agentRole: q.role, text: q.title, options: JSON.parse(q.options) as string[], createdAt: q.created_at
    }))
  }

  /** Returns the task the question was about. */
  answer(id: string, answer: string): string {
    const text = answer.trim()
    if (!text) throw new UserError('Write an answer first.')
    if (text.length > MAX_ANSWER) throw new UserError('That answer is too long.')
    const [question] = this.rows("q.status = 'pending' AND q.id = ?", id)
    if (!question) throw new UserError('This question was already answered.')
    this.db.prepare("UPDATE approvals SET status = 'answered', answer = ?, answered_at = ? WHERE id = ?").run(text, Date.now(), id)
    return question.task_id
  }

  /** The answers the agent has not read yet. They count as read from now on, unless `undo` is called. */
  takeAnswers(taskId: string): { text: string; undo: () => void } | null {
    const rows = this.rows("q.status = 'answered' AND q.told = 0 AND q.task_id = ?", taskId)
    if (rows.length === 0) return null
    const mark = (told: number) => {
      for (const { id } of rows) this.db.prepare('UPDATE approvals SET told = ? WHERE id = ?').run(told, id)
    }
    mark(1)
    return { text: rows.map((q) => `You asked: ${q.title}\nThe user answered: ${q.answer}`).join('\n\n'), undo: () => mark(0) }
  }

  /** The questions no longer matter, because the task goes on or ends without an answer. */
  drop(taskId: string): void {
    this.db.prepare("UPDATE approvals SET status = 'expired' WHERE status = 'pending' AND task_id = ?").run(taskId)
  }

  private rows(where: string, value: string): Row[] {
    return this.db.prepare(`SELECT q.*, a.role FROM approvals q JOIN agents a ON a.id = q.agent_id
                            WHERE q.kind = 'question' AND ${where} ORDER BY q.created_at, q.rowid`).all(value) as unknown as Row[]
  }
}
