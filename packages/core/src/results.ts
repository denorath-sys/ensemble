import { realpathSync } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { git } from './git'
import type { ProjectStore } from './projects'
import { UserError, type FileKind, type ProjectResult, type ResultFile } from './types'

const KINDS: [FileKind, string[]][] = [
  ['page', ['.html', '.htm']],
  ['image', ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.ico', '.bmp']],
  ['sound', ['.mp3', '.wav', '.ogg', '.m4a', '.flac']],
  ['video', ['.mp4', '.webm', '.mov']]
]
const MAX_FILES = 2000
const MAX_TEXT = 400_000

/**
 * What a project looks like now, and what a request changed in it. Reads only.
 * Hidden files and files that usually hold secrets are never shown, nor given to a page in the preview.
 */
export class Results {
  private readonly db: DatabaseSync
  private readonly projects: ProjectStore

  constructor(db: DatabaseSync, projects: ProjectStore) {
    this.db = db
    this.projects = projects
  }

  /** Every file of the project, and those a request made or changed. */
  async of(projectId: string, requestId: string | null): Promise<ProjectResult> {
    const { path } = this.project(projectId)
    const names = (await git(path, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')).split('\0').filter((f) => f && isShown(f))
    const changes = new Map<string, ResultFile['change']>()
    for (const commit of requestId ? this.commitsOf(projectId, requestId) : []) {
      const parts = (await git(path, 'diff', '--no-ext-diff', '--no-renames', '--name-status', '-z', `${commit}^1`, commit)).split('\0')
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const file = parts[i + 1]!
        const before = changes.get(file)
        const change = parts[i] === 'D' ? 'removed' : parts[i] === 'A' || before === 'made' ? 'made' : 'changed'
        // Made and removed again within the same request: nothing to show.
        if (change === 'removed' && before === 'made') changes.delete(file)
        else changes.set(file, change)
      }
    }
    const all = [...new Set([...names, ...[...changes.keys()].filter(isShown)])].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))
    // What the request touched comes first, so it is never cut off.
    const files = [...all.filter((f) => changes.has(f)), ...all.filter((f) => !changes.has(f))].slice(0, MAX_FILES)
    return { files: files.map((file) => ({ path: file, kind: kindOf(file), change: changes.get(file) ?? null })) }
  }

  /** What a request changed in one file, line by line, as git writes it. */
  async diff(projectId: string, requestId: string, file: string): Promise<string> {
    const { path } = this.project(projectId)
    if (!isShown(file)) throw new UserError('This file cannot be shown.')
    const parts: string[] = []
    for (const commit of this.commitsOf(projectId, requestId)) {
      parts.push(await git(path, '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', `${commit}^1`, commit, '--', file))
    }
    const text = parts.filter(Boolean).join('\n')
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n…` : text
  }

  /** A file's text. Null when it is something else, or too large to read here. */
  async text(projectId: string, file: string): Promise<string | null> {
    const path = this.find(projectId, file)
    if (!path) throw new UserError('This file is no longer in the project folder.')
    if ((await stat(path)).size > MAX_TEXT) return null
    const handle = await open(path)
    try {
      const data = await handle.readFile()
      return data.includes(0) ? null : data.toString('utf8')
    } finally {
      await handle.close()
    }
  }

  /** The real place of a file in the project folder. Null when it is not there, hidden, or a link that leads outside. */
  find(projectId: string, file: string): string | null {
    const { path } = this.project(projectId)
    const parts = file.split('/').filter(Boolean)
    if (!isShown(parts.join('/')) || parts.some((p) => p.includes('\\') || p.includes('\0'))) return null
    try {
      const root = realpathSync.native(path)
      const real = realpathSync.native(join(root, ...parts))
      const inside = relative(root, real)
      // The link's target counts too: it may be a hidden file.
      return (real === root || real.startsWith(root + sep)) && isShown(inside.split(sep).join('/')) ? real : null
    } catch {
      return null
    }
  }

  private project(id: string) {
    const project = this.projects.get(id)
    if (project.missing) throw new UserError('The project folder could not be found.')
    return project
  }

  /** The checkpoints of a request and of everything handed on from it, oldest first. */
  private commitsOf(projectId: string, requestId: string): string[] {
    const rows = this.db.prepare(`
      WITH RECURSIVE part(id) AS (SELECT id FROM tasks WHERE id = ? UNION SELECT t.id FROM tasks t JOIN part ON t.parent_id = part.id)
      SELECT commit_sha FROM checkpoints WHERE project_id = ? AND task_id IN (SELECT id FROM part) ORDER BY created_at, rowid`).all(requestId, projectId)
    return (rows as { commit_sha: string }[]).map((r) => r.commit_sha)
  }
}

const SECRET = /^(id_rsa|id_ed25519|.*\.(pem|key|p12|keystore))$/i

/** Every part of the path counts, so nothing in .git is ever shown. */
export const isShown = (file: string): boolean => file.split('/').every((part) => !part.startsWith('.') && !SECRET.test(part))

export const kindOf = (file: string): FileKind => KINDS.find(([, endings]) => endings.includes(extname(file).toLowerCase()))?.[0] ?? 'text'

const depth = (file: string): number => file.split('/').length
