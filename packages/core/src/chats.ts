import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentAdapter, AgentRun, RunResult } from '@ensemble/adapters/types'
import { listGiven, type Attachments } from './attachments'
import type { ProjectStore } from './projects'
import {
  UserError,
  type Chat, type ChatMessage, type ChatMessageStatus, type ChatSummary, type NewChatInput, type SendChatInput
} from './types'

interface Options {
  db: DatabaseSync
  projects: ProjectStore
  adapters: AgentAdapter[]
  /** Chats outside a project get an empty folder here. */
  chatRoot: string
  /** Called with the chat's id, and with its project's id when it has one. */
  onChange: (id: string) => void
  /** Called while an answer is being written, with the answer as far as it has come. */
  onTyping?: (answerId: number, text: string) => void
  /** Files the user gives along with messages. */
  attachments?: Attachments
  /** How long an agent may go without any sign of life, in milliseconds. */
  quietLimit?: number
  /** Whether an agent is installed and signed in. Asks the CLI itself when left out. */
  isReady?: (adapter: AgentAdapter) => Promise<boolean>
}

interface ChatRow { id: string; project_id: string | null; title: string; folder: string; with_adapters: string; created_at: number; updated_at: number }
interface MessageRow { id: number; adapter: string | null; reply_to: number | null; text: string; step: string | null; status: ChatMessageStatus; created_at: number }

const TITLE_LENGTH = 60
/** What an agent that missed part of the conversation is told, at most. */
const CATCH_UP_MESSAGES = 20
const CATCH_UP_LENGTH = 2000
const QUIET_LIMIT = 10 * 60_000
const INTERRUPTED = 'Ensemble was closed while this was being answered.'
const STOPPED = 'Stopped.'

/**
 * Conversations with one or more agents. They read and search, and change nothing:
 * each adapter runs its CLI in a read-only mode, and every run continues the agent's own session.
 */
export class Chats {
  private readonly o: Options
  /** By the id of the answer being written. */
  private readonly running = new Map<number, { chatId: string; run: AgentRun | null; stopped: boolean; done: Promise<void> }>()

  constructor(options: Options) {
    this.o = options
    // Answers cut off when Ensemble closed.
    options.db.prepare("UPDATE chat_messages SET status = 'stopped', step = NULL, text = CASE text WHEN '' THEN ? ELSE text END WHERE status = 'working'")
      .run(INTERRUPTED)
  }

  get busy(): boolean { return this.running.size > 0 }

  list(): ChatSummary[] {
    const rows = this.o.db.prepare('SELECT * FROM chats ORDER BY updated_at DESC').all() as unknown as ChatRow[]
    return rows.map((r) => this.summary(r))
  }

  /** The newest chat about a project, if there is one. */
  ofProject(projectId: string): Chat | null {
    const row = this.o.db.prepare('SELECT id FROM chats WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1').get(projectId) as { id: string } | undefined
    return row ? this.get(row.id) : null
  }

  get(id: string): Chat {
    const row = this.row(id)
    const files = this.o.attachments?.ofChat(id)
    const messages = this.o.db.prepare('SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY id').all(id) as unknown as MessageRow[]
    return {
      ...this.summary(row),
      with: JSON.parse(row.with_adapters) as string[],
      messages: messages.map((m): ChatMessage => ({
        id: m.id, adapter: m.adapter, replyTo: m.reply_to, text: m.text, step: m.step, status: m.status, createdAt: m.created_at,
        attachments: files?.get(m.id) ?? []
      }))
    }
  }

  async create(input: NewChatInput): Promise<Chat> {
    this.check(input.with)
    const id = randomUUID()
    let folder: string
    if (input.projectId) {
      const project = this.o.projects.get(input.projectId)
      if (project.missing) throw new UserError('This project’s folder was moved or deleted.')
      folder = project.path
    } else {
      folder = join(this.o.chatRoot, id)
      await mkdir(folder, { recursive: true })
    }
    const now = Date.now()
    this.o.db.prepare('INSERT INTO chats (id, project_id, title, folder, with_adapters, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, input.projectId ?? null, 'New chat', folder, JSON.stringify(input.with), now, now)
    this.changed(id)
    return this.get(id)
  }

  /** Sends the user's message to each chosen agent. Returns at once; the answers arrive as changes. */
  send(input: SendChatInput): Chat {
    const text = input.text.trim()
    if (!text) throw new UserError('Write a message first.')
    this.check(input.with)
    const files = input.attachments ?? []
    this.o.attachments?.check(files)
    const chat = this.row(input.chatId)
    if (chat.project_id && this.o.projects.get(chat.project_id).missing) throw new UserError('This project’s folder was moved or deleted.')
    const busy = [...this.running.values()].some((r) => r.chatId === chat.id)
    if (busy) throw new UserError('Wait for the answer, or stop it, before sending the next message.')

    const now = Date.now()
    const insert = this.o.db.prepare('INSERT INTO chat_messages (chat_id, adapter, reply_to, text, status, created_at) VALUES (?,?,?,?,?,?)')
    const question = Number(insert.run(chat.id, null, null, text, 'done', now).lastInsertRowid)
    this.o.attachments?.give(files, { messageId: question })
    const first = this.o.db.prepare('SELECT count(*) AS n FROM chat_messages WHERE chat_id = ? AND adapter IS NULL').get(chat.id) as { n: number }
    this.o.db.prepare('UPDATE chats SET with_adapters = ?, updated_at = ?, title = CASE WHEN ? = 1 THEN ? ELSE title END WHERE id = ?')
      .run(JSON.stringify(input.with), now, first.n, titleOf(text), chat.id)
    for (const adapter of input.with) {
      const answer = Number(insert.run(chat.id, adapter, question, '', 'working', now).lastInsertRowid)
      const job = { chatId: chat.id, run: null as AgentRun | null, stopped: false, done: Promise.resolve() }
      this.running.set(answer, job)
      job.done = this.answer(chat, adapter, question, answer, job)
        .catch((error: Error) => this.finish(answer, 'failed', error.message))
        .finally(() => { this.running.delete(answer); this.changed(chat.id) })
    }
    this.changed(chat.id)
    return this.get(chat.id)
  }

  /** Who the next message goes to, such as after comparing answers. */
  choose(chatId: string, adapters: string[]): Chat {
    this.check(adapters)
    this.o.db.prepare('UPDATE chats SET with_adapters = ? WHERE id = ?').run(JSON.stringify(adapters), this.row(chatId).id)
    this.changed(chatId)
    return this.get(chatId)
  }

  stop(chatId: string): void {
    for (const job of this.running.values()) {
      if (job.chatId !== chatId) continue
      job.stopped = true
      job.run?.stop()
    }
  }

  /** Removes the chat. A chat's own folder goes too; a project's folder is never touched. */
  async remove(chatId: string): Promise<void> {
    const chat = this.row(chatId)
    this.stop(chatId)
    await Promise.all([...this.running.values()].filter((j) => j.chatId === chatId).map((j) => j.done))
    this.o.db.prepare('DELETE FROM chats WHERE id = ?').run(chatId)
    if (!chat.project_id && chat.folder.startsWith(join(this.o.chatRoot, chat.id))) await rm(chat.folder, { recursive: true, force: true })
    this.changed(chatId, chat.project_id)
  }

  async shutdown(): Promise<void> {
    for (const job of this.running.values()) { job.stopped = true; job.run?.stop() }
    await Promise.all([...this.running.values()].map((j) => j.done))
  }

  private async answer(chat: ChatRow, adapterId: string, question: number, answer: number, job: { run: AgentRun | null; stopped: boolean }): Promise<void> {
    const adapter = this.o.adapters.find((a) => a.id === adapterId)!
    const ready = this.o.isReady ? await this.o.isReady(adapter) : await adapter.status().then((s) => s.installed && s.signedIn)
    if (!ready) throw new UserError(`${adapter.name} is not connected. Connect it on the Agents page.`)
    const session = this.o.db.prepare('SELECT external_id, seen_id FROM chat_agents WHERE chat_id = ? AND adapter = ?')
      .get(chat.id, adapterId) as { external_id: string | null; seen_id: number } | undefined
    if (job.stopped) return this.finish(answer, 'stopped', STOPPED)

    const given = [...(this.o.attachments?.ofChat(chat.id) ?? [])].map(([message, files]) => ({ message, files: files.map((f) => ({ path: this.o.attachments!.find(f.id)!, kind: f.kind })) }))
    const run = await adapter.start({
      workdir: chat.folder,
      prompt: this.promptFor(chat.id, adapterId, question, session?.external_id ? session.seen_id : 0),
      instructions: this.instructionsFor(chat),
      protectedPaths: [chat.folder],
      readOnly: true,
      readDirs: given.flatMap((g) => g.files.map((f) => dirname(f.path))),
      images: given.filter((g) => g.message === question).flatMap((g) => g.files.filter((f) => f.kind === 'image').map((f) => f.path)),
      ...(session?.external_id ? { resume: session.external_id } : {})
    })
    job.run = run
    if (job.stopped) run.stop()
    const result = await this.follow(chat, adapterId, answer, run)
    if (result.outcome === 'ok') {
      this.o.db.prepare('INSERT INTO chat_agents (chat_id, adapter, seen_id) VALUES (?,?,?) ON CONFLICT DO UPDATE SET seen_id = excluded.seen_id')
        .run(chat.id, adapterId, answer)
    }
    const stopped = job.stopped && result.outcome !== 'ok'
    this.finish(answer, stopped ? 'stopped' : result.outcome === 'ok' ? 'done' : 'failed',
      stopped ? this.textOf(answer) || STOPPED : result.message)
  }

  private async follow(chat: ChatRow, adapterId: string, answer: number, run: AgentRun): Promise<RunResult> {
    const update = this.o.db.prepare('UPDATE chat_messages SET text = ?, step = ? WHERE id = ?')
    let text = ''
    let quiet = false
    const limit = this.o.quietLimit ?? QUIET_LIMIT
    const watchdog = setTimeout(() => { quiet = true; run.stop() }, limit)
    let result: RunResult | null = null
    try {
      for await (const event of run.stream()) {
        watchdog.refresh()
        if (event.type === 'started') {
          this.o.db.prepare('INSERT INTO chat_agents (chat_id, adapter, external_id) VALUES (?,?,?) ON CONFLICT DO UPDATE SET external_id = excluded.external_id')
            .run(chat.id, adapterId, event.externalId)
        }
        if (event.type === 'typing' || event.type === 'text') this.o.onTyping?.(answer, event.text)
        // Kept for when it is stopped halfway, but not written to the disk for every word.
        if (event.type === 'typing') { text = event.text; continue }
        if (event.type === 'text') { text = event.text; update.run(text, null, answer) }
        if (event.type === 'tool') update.run(text, event.summary, answer)
        if (event.type === 'finished') result = event
        this.changed(chat.id)
      }
      if (text) update.run(text, null, answer)
    } finally {
      clearTimeout(watchdog)
    }
    if (quiet) return { outcome: 'failed', message: `No answer came for ${Math.round(limit / 60_000)} minutes, so it was stopped.`, inputTokens: null, outputTokens: null }
    return result ?? { outcome: 'failed', message: 'The agent ended without an answer.', inputTokens: null, outputTokens: null }
  }

  /**
   * The new message, with what was said since this agent last finished an answer. Of an answer that was stopped, that is the
   * part the user can still read: the agent's own session does not keep it.
   */
  private promptFor(chatId: string, adapterId: string, question: number, seenId: number): string {
    const message = this.said(chatId, question, this.textOf(question))
    const missed = (this.o.db.prepare(`
      SELECT * FROM chat_messages
      WHERE chat_id = ? AND id > ? AND id < ?
        AND ((status = 'done' AND (adapter IS NULL OR adapter != ?)) OR (status = 'stopped' AND text NOT IN (?, ?)))
      ORDER BY id DESC LIMIT ?`).all(chatId, seenId, question, adapterId, STOPPED, INTERRUPTED, CATCH_UP_MESSAGES) as unknown as MessageRow[]).reverse()
    if (missed.length === 0) return message
    const who = (m: MessageRow) => {
      const name = m.adapter === null ? 'User' : m.adapter === adapterId ? 'You' : this.nameOf(m.adapter)
      return m.status === 'stopped' ? `${name} (stopped before the end; the user saw only this part)` : name
    }
    const said = missed.map((m) => `${who(m)}: ${this.said(chatId, m.id, cut(m.text))}`).join('\n\n')
    // Whether it was asked anything in that time, even if its answer was stopped before the first word.
    const tookPart = this.o.db.prepare('SELECT 1 FROM chat_messages WHERE chat_id = ? AND id > ? AND id < ? AND adapter = ?').get(chatId, seenId, question, adapterId)
    return `Earlier in this conversation${tookPart ? '' : ', which you did not take part in'}:\n\n${said}\n\nNow the user says:\n${message}`
  }

  /** A message together with the files the user gave with it. */
  private said(chatId: string, id: number, text: string): string {
    const files = this.o.attachments?.ofChat(chatId).get(id)
    if (!files) return text
    return `${text}\n\nThe user attached these files. Look at each one before you answer:\n${listGiven(files.map((f) => ({ path: this.o.attachments!.find(f.id)!, kind: f.kind })))}`
  }

  private instructionsFor(chat: ChatRow): string {
    const place = chat.project_id
      ? (() => {
          const p = this.o.projects.get(chat.project_id)
          return `The current folder is the user's project “${p.name}”.${p.goal ? ` Its goal: ${p.goal}` : ''} You may read and search it to answer.`
        })()
      : 'The current folder is empty. This conversation is not about files on the user’s computer.'
    return [
      'You are in a conversation with the user, inside Ensemble, an app where AI agents work together.',
      place,
      'This is only a conversation: you cannot change files or run commands here, and you should not try.',
      'If the user wants something built or changed, say that they can give it as a task in a project.',
      'Answer clearly and to the point, in the language the user writes in.'
    ].join('\n')
  }

  private finish(id: number, status: ChatMessageStatus, text: string): void {
    this.o.db.prepare('UPDATE chat_messages SET status = ?, text = ?, step = NULL WHERE id = ?').run(status, text, id)
  }

  private check(adapters: string[]): void {
    if (adapters.length === 0) throw new UserError('Choose at least one agent to talk to.')
    for (const id of adapters) {
      if (!this.o.adapters.some((a) => a.id === id)) throw new UserError('This agent is not available in this version of Ensemble.')
    }
  }

  private row(id: string): ChatRow {
    const row = this.o.db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as ChatRow | undefined
    if (!row) throw new UserError('This chat no longer exists.')
    return row
  }

  private summary(row: ChatRow): ChatSummary {
    return {
      id: row.id, title: row.title, projectId: row.project_id, updatedAt: row.updated_at,
      working: [...this.running.values()].some((j) => j.chatId === row.id)
    }
  }

  private textOf(id: number): string {
    return (this.o.db.prepare('SELECT text FROM chat_messages WHERE id = ?').get(id) as { text: string }).text
  }

  private nameOf(adapter: string): string {
    return this.o.adapters.find((a) => a.id === adapter)?.name ?? adapter
  }

  private changed(chatId: string, projectId?: string | null): void {
    this.o.onChange(chatId)
    const project = projectId !== undefined ? projectId
      : (this.o.db.prepare('SELECT project_id FROM chats WHERE id = ?').get(chatId) as { project_id: string | null } | undefined)?.project_id
    if (project) this.o.onChange(project)
    this.o.onChange('chats')
  }
}

function titleOf(text: string): string {
  const line = text.split('\n').find((l) => l.trim())?.trim() ?? 'New chat'
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : line
}

const cut = (text: string) => (text.length > CATCH_UP_LENGTH ? `${text.slice(0, CATCH_UP_LENGTH)}…` : text)
