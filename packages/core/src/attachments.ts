import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { exclude } from './git'
import { ATTACHMENT_LIMIT, UserError, type Attachment } from './types'

interface Row { id: string; name: string; kind: Attachment['kind']; size: number }
/** Who an attachment belongs to once it was sent. */
type Owner = { taskId: string } | { messageId: number }

const MAX_COUNT = 10
/** The types every provider's models can look at. */
const PICTURES = ['.png', '.jpg', '.jpeg', '.gif', '.webp']
/** In an agent's own copy of the project. Kept out of checkpoints. */
const FOLDER = '.ensemble'

/** Pictures and files the user gives along with a task or a question. Ensemble keeps its own copy of each. */
export class Attachments {
  private readonly db: DatabaseSync
  private readonly root: string

  constructor(db: DatabaseSync, root: string) {
    this.db = db
    this.root = root
    // Never sent, or their task or chat is gone.
    db.exec('DELETE FROM attachments WHERE task_id IS NULL AND message_id IS NULL')
    mkdirSync(root, { recursive: true })
    const known = new Set((db.prepare('SELECT id FROM attachments').all() as { id: string }[]).map((r) => r.id))
    for (const dir of readdirSync(root)) if (!known.has(dir)) rmSync(join(root, dir), { recursive: true, force: true })
  }

  async add(name: string, data: Uint8Array): Promise<Attachment> {
    if (data.byteLength > ATTACHMENT_LIMIT) throw new UserError(`“${name}” is too large. Files can be up to ${ATTACHMENT_LIMIT / 1024 / 1024} MB.`)
    if (data.byteLength === 0) throw new UserError(`“${name}” is empty, or it is a folder.`)
    const row: Row = { id: randomUUID(), name: safeName(name), kind: PICTURES.includes(extname(name).toLowerCase()) ? 'image' : 'file', size: data.byteLength }
    await mkdir(join(this.root, row.id))
    await writeFile(this.pathOf(row), data)
    this.db.prepare('INSERT INTO attachments (id, name, kind, size, created_at) VALUES (?,?,?,?,?)').run(row.id, row.name, row.kind, row.size, Date.now())
    return row
  }

  /** Takes back one that was not sent yet. */
  async remove(id: string): Promise<void> {
    const { changes } = this.db.prepare('DELETE FROM attachments WHERE id = ? AND task_id IS NULL AND message_id IS NULL').run(id)
    if (changes) await rm(join(this.root, id), { recursive: true, force: true })
  }

  /** Throws when these cannot be sent, before anything is started. */
  check(ids: string[]): void {
    if (ids.length > MAX_COUNT) throw new UserError(`You can attach up to ${MAX_COUNT} files at a time.`)
    for (const id of ids) {
      const row = this.db.prepare('SELECT task_id, message_id FROM attachments WHERE id = ?').get(id) as { task_id: string | null; message_id: number | null } | undefined
      if (!row || row.task_id !== null || row.message_id !== null) throw new UserError('An attached file is no longer there. Add it again.')
    }
  }

  give(ids: string[], owner: Owner): void {
    const update = this.db.prepare('UPDATE attachments SET task_id = ?, message_id = ? WHERE id = ?')
    for (const id of ids) update.run('taskId' in owner ? owner.taskId : null, 'messageId' in owner ? owner.messageId : null, id)
  }

  /** By task. */
  ofProject(projectId: string): Map<string, Attachment[]> {
    return this.group(this.db.prepare('SELECT a.*, a.task_id AS owner FROM attachments a JOIN tasks t ON t.id = a.task_id WHERE t.project_id = ? ORDER BY a.created_at, a.rowid').all(projectId))
  }

  /** By message. */
  ofChat(chatId: string): Map<number, Attachment[]> {
    return this.group(this.db.prepare('SELECT a.*, a.message_id AS owner FROM attachments a JOIN chat_messages m ON m.id = a.message_id WHERE m.chat_id = ? ORDER BY a.created_at, a.rowid').all(chatId))
  }

  /** Where Ensemble's copy is. Null when there is none. */
  find(id: string): string | null {
    const row = this.db.prepare('SELECT * FROM attachments WHERE id = ?').get(id) as unknown as Row | undefined
    return row ? this.pathOf(row) : null
  }

  /**
   * Puts a task's files into the agent's work folder, in place of those of an earlier task.
   * Their names have no spaces: small models forget the quotes a shell needs, and the app's own data folder has a space on macOS.
   */
  async bring(files: Attachment[], worktree: string): Promise<Given[]> {
    const folder = join(worktree, FOLDER)
    if (!files.length && !existsSync(folder)) return []
    await rm(folder, { recursive: true, force: true })
    if (!files.length) return []
    await exclude(worktree, '# Added by Ensemble: files you attached to a task', [`/${FOLDER}/`])
    await mkdir(folder)
    const given: Given[] = []
    for (const file of files) {
      const ending = extname(file.name)
      let name = file.name
      for (let n = 2; given.some((g) => g.path === `${FOLDER}/${name}`); n++) name = `${file.name.slice(0, -ending.length || undefined)}-${n}${ending}`
      await copyFile(this.pathOf(file), join(folder, name))
      given.push({ path: `${FOLDER}/${name}`, kind: file.kind })
    }
    return given
  }

  private pathOf({ id, name }: Pick<Row, 'id' | 'name'>): string { return join(this.root, id, name) }

  private group<K extends string | number>(rows: unknown[]): Map<K, Attachment[]> {
    const groups = new Map<K, Attachment[]>()
    for (const { owner, id, name, kind, size } of rows as (Row & { owner: K })[]) groups.set(owner, [...(groups.get(owner) ?? []), { id, name, kind, size }])
    return groups
  }
}

/** A file as an agent is told about it. */
export interface Given { path: string; kind: Attachment['kind'] }

export const listGiven = (files: Given[]): string => files.map((f) => `- ${f.path}${f.kind === 'image' ? ' (a picture)' : ''}`).join('\n')

/** Works on every system and needs no quotes in a shell. */
export function safeName(name: string): string {
  const flat = name.split(/[\\/]/).at(-1)!.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+/, '')
  const ending = extname(flat).slice(0, 12)
  const stem = flat.slice(0, flat.length - extname(flat).length).slice(0, 60).replace(/-+$/, '')
  // Windows keeps names such as CON for devices.
  return `${!stem || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? `file${stem && `-${stem}`}` : stem}${ending}`
}
