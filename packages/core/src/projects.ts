import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { access, appendFile, constants, mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, parse, relative, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { commitAll, git, headCommit, initRepo, repoRoot } from './git'
import {
  APPROVAL_LEVELS, UserError,
  type ApprovalLevel, type Checkpoint, type CreateProjectInput, type OpenFolderInput,
  type OpenFolderResult, type Project, type ProjectDetail, type ProjectSummary
} from './types'

interface ProjectRow {
  id: string; name: string; goal: string; path: string
  approval_level: ApprovalLevel; created_at: number; opened_at: number
}
interface CheckpointRow { id: string; project_id: string; commit_sha: string; label: string; created_at: number }

const toProject = (r: ProjectRow): Project => ({
  id: r.id, name: r.name, goal: r.goal, path: r.path,
  approvalLevel: r.approval_level, createdAt: r.created_at, openedAt: r.opened_at
})
const toCheckpoint = (r: CheckpointRow): Checkpoint => ({
  id: r.id, projectId: r.project_id, commitSha: r.commit_sha, label: r.label, createdAt: r.created_at
})

/** Files that usually hold secrets. Kept out of history when Ensemble starts it. */
const SECRET_PATTERNS = ['.env', '.env.*', '!.env.example', '*.pem', '*.key', '*.p12', '*.keystore', 'id_rsa', 'id_ed25519']
const NEW_PROJECT_IGNORE = ['.DS_Store', 'Thumbs.db', 'node_modules/', ...SECRET_PATTERNS]

export class ProjectStore {
  private readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  list(): ProjectSummary[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY opened_at DESC, rowid DESC').all()
    return (rows as unknown as ProjectRow[]).map((r) => withMissing(toProject(r)))
  }

  get(id: string): ProjectDetail {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as unknown as ProjectRow | undefined
    if (!row) throw new UserError('This project is no longer in the list.')
    const checkpoints = this.db
      .prepare('SELECT * FROM checkpoints WHERE project_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(id) as unknown as CheckpointRow[]
    return { ...withMissing(toProject(row)), checkpoints: checkpoints.map(toCheckpoint) }
  }

  /** Same as get, and moves the project to the top of the list. */
  open(id: string): ProjectDetail {
    const project = this.get(id)
    if (!project.missing) this.db.prepare('UPDATE projects SET opened_at = ? WHERE id = ?').run(Date.now(), id)
    return this.get(id)
  }

  async create(input: CreateProjectInput): Promise<ProjectDetail> {
    const name = cleanName(input.name)
    const goal = input.goal.trim()
    const level = cleanLevel(input.approvalLevel)
    const parent = await usableFolder(input.parentDir)
    const enclosing = await repoRoot(parent)
    if (enclosing) {
      throw new UserError(`"${basename(enclosing)}" already has its own version history. Choose a place outside it.`)
    }

    const path = join(parent, folderName(name))
    try {
      await mkdir(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new UserError(`There is already a folder called "${basename(path)}" there. Pick another name, or open that folder instead.`)
      }
      throw error
    }

    // The folder is ours from here on, so it can be removed if a later step fails.
    try {
      await writeFile(join(path, '.gitignore'), NEW_PROJECT_IGNORE.join('\n') + '\n')
      await writeFile(join(path, 'README.md'), `# ${name}\n${goal ? `\n${goal}\n` : ''}`)
      await initRepo(path)
      const commit = await commitAll(path, 'Project created')
      return this.insert({ name, goal, path, level, commit, label: 'Project created' })
    } catch (error) {
      await rm(path, { recursive: true, force: true })
      throw error
    }
  }

  async openFolder(input: OpenFolderInput): Promise<OpenFolderResult> {
    const path = await usableFolder(input.path)
    if (path === parse(path).root || path === realpathSync(homedir())) {
      throw new UserError('That folder is too broad. Choose the folder of one project.')
    }

    const known = this.db.prepare('SELECT id FROM projects WHERE path = ?').get(path) as { id: string } | undefined
    const root = await repoRoot(path)
    if (root && relative(realpathSync(root), path) !== '') {
      throw new UserError(`This folder is part of "${basename(root)}". Open that folder instead.`)
    }

    const head = root ? await headCommit(path) : null
    if (!head && !input.allowInit) return { status: 'needs_init', path, name: basename(path) }
    if (known && head) return { status: 'opened', project: this.open(known.id) }

    let commit = head
    if (!commit) {
      if (!root) await initRepo(path)
      await excludeSecrets(path)
      commit = await commitAll(path, 'Before Ensemble')
    }
    if (known) {
      this.addCheckpoint(known.id, commit, 'Version history started')
      return { status: 'opened', project: this.open(known.id) }
    }
    const project = this.insert({
      name: basename(path), goal: '', path, level: 'big_decisions', commit, label: 'Opened in Ensemble'
    })
    return { status: 'opened', project }
  }

  update(id: string, change: { goal?: string; approvalLevel?: ApprovalLevel }): ProjectDetail {
    const current = this.get(id)
    this.db.prepare('UPDATE projects SET goal = ?, approval_level = ? WHERE id = ?').run(
      change.goal === undefined ? current.goal : change.goal.trim(),
      change.approvalLevel === undefined ? current.approvalLevel : cleanLevel(change.approvalLevel),
      id
    )
    return this.get(id)
  }

  /** Takes the project off the list. The folder is never touched. */
  forget(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id)
  }

  private insert(p: { name: string; goal: string; path: string; level: ApprovalLevel; commit: string; label: string }): ProjectDetail {
    const id = randomUUID()
    const now = Date.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // A folder deleted and then created again would clash with its old entry.
      this.db.prepare('DELETE FROM projects WHERE path = ?').run(p.path)
      this.db
        .prepare('INSERT INTO projects (id, name, goal, path, approval_level, created_at, opened_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, p.name, p.goal, p.path, p.level, now, now)
      this.addCheckpoint(id, p.commit, p.label)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.get(id)
  }

  private addCheckpoint(projectId: string, commit: string, label: string): void {
    this.db
      .prepare('INSERT INTO checkpoints (id, project_id, commit_sha, label, created_at) VALUES (?,?,?,?,?)')
      .run(randomUUID(), projectId, commit, label, Date.now())
  }
}

function withMissing(project: Project): ProjectSummary {
  return { ...project, missing: !existsSync(project.path) }
}

function cleanLevel(level: ApprovalLevel): ApprovalLevel {
  if (!APPROVAL_LEVELS.includes(level)) throw new UserError('Unknown approval level.')
  return level
}

function cleanName(raw: string): string {
  const name = raw.replace(/\s+/g, ' ').trim()
  if (!name) throw new UserError('Give the project a name.')
  if (name.length > 80) throw new UserError('That name is too long. Keep it under 80 characters.')
  return name
}

/** A folder name that is valid on macOS, Windows and Linux. Keeps non-English letters. */
export function folderName(name: string): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. -]+|[. ]+$/g, '')
  if (!cleaned) throw new UserError('Use at least one letter or number in the name.')
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(cleaned) ? `${cleaned} project` : cleaned
}

async function usableFolder(path: string): Promise<string> {
  let real: string
  try {
    real = realpathSync(path)
    if (!statSync(real).isDirectory()) throw new Error('not a folder')
  } catch {
    throw new UserError('That folder could not be found.')
  }
  try {
    await access(real, constants.R_OK | constants.W_OK)
  } catch {
    throw new UserError('Ensemble is not allowed to write in that folder.')
  }
  return real.length > 1 && real.endsWith(sep) ? dirname(join(real, 'x')) : real
}

async function excludeSecrets(path: string): Promise<void> {
  const file = join(path, await git(path, 'rev-parse', '--git-path', 'info/exclude'))
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, `\n# Added by Ensemble: files that usually hold secrets\n${SECRET_PATTERNS.join('\n')}\n`)
}
