import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { devNull } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { UserError } from './types'

const run = promisify(execFile)

/**
 * Commits are made as Ensemble, so the app works without a git identity set up.
 * Hooks are off: they are programs, and a checkpoint must not start any.
 */
const OURS = [
  '-c', 'user.name=Ensemble', '-c', 'user.email=ensemble@localhost',
  '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${devNull}`
]

/** Files that usually hold secrets. Kept out of checkpoints. */
export const SECRET_PATTERNS = ['.env', '.env.*', '!.env.example', '*.pem', '*.key', '*.p12', '*.keystore', 'id_rsa', 'id_ed25519']
const EXCLUDE_HEADER = '# Added by Ensemble: files that usually hold secrets'

/** GIT_DIR and friends from the parent process would point git at the wrong repo. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith('GIT_')) env[key] = value
  }
  env.GIT_TERMINAL_PROMPT = '0'
  env.LC_ALL = 'C'
  return env
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  try {
    const { stdout } = await run('git', args, { cwd, env: cleanEnv(), maxBuffer: 32 * 1024 * 1024 })
    return stdout.trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && existsSync(cwd)) {
      throw new UserError('Git is not installed on this computer. Ensemble needs it to keep checkpoints.')
    }
    throw error
  }
}

/** Top folder of the repository that contains `dir`, or null. */
export async function repoRoot(dir: string): Promise<string | null> {
  try {
    return await git(dir, 'rev-parse', '--show-toplevel')
  } catch (error) {
    if (error instanceof UserError) throw error
    if (String((error as { stderr?: string }).stderr).includes('not a git repository')) return null
    throw error
  }
}

export async function headCommit(dir: string): Promise<string | null> {
  try {
    return await git(dir, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}')
  } catch (error) {
    if (error instanceof UserError) throw error
    return null
  }
}

export async function initRepo(dir: string): Promise<void> {
  await git(dir, 'init', '--quiet', '--initial-branch=main')
}

/** Commits everything that is not ignored. Returns the new commit id. */
export async function commitAll(dir: string, message: string): Promise<string> {
  await git(dir, 'add', '--all')
  await git(dir, ...OURS, 'commit', '--quiet', '--allow-empty', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}

/** Commits these files and nothing else, whatever else has changed. */
export async function commitOnly(dir: string, files: string[], message: string): Promise<void> {
  await git(dir, 'add', '--', ...files)
  await git(dir, ...OURS, 'commit', '--quiet', '-m', message, '--', ...files)
}

export async function isClean(dir: string, file: string): Promise<boolean> {
  return (await git(dir, 'status', '--porcelain', '--', file)) === ''
}

export async function isIgnored(dir: string, file: string): Promise<boolean> {
  return git(dir, 'check-ignore', '--quiet', '--', file).then(() => true, (error) => {
    if ((error as { code?: unknown }).code === 1) return false // git check-ignore: not ignored
    throw error
  })
}

/** Ignores secret files for this computer only, without changing the user's own files. */
export async function excludeSecrets(dir: string): Promise<void> {
  await exclude(dir, EXCLUDE_HEADER, SECRET_PATTERNS)
}

/** Adds these patterns once, for the project and all its worktrees. */
export async function exclude(dir: string, header: string, patterns: string[]): Promise<void> {
  const file = resolve(dir, await git(dir, 'rev-parse', '--git-path', 'info/exclude'))
  if (existsSync(file) && (await readFile(file, 'utf8')).includes(header)) return
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, `\n${header}\n${patterns.join('\n')}\n`)
}

export async function hasChanges(dir: string): Promise<boolean> {
  return (await git(dir, 'status', '--porcelain')) !== ''
}

/** The repository's shared .git folder, also when `dir` is a worktree. */
export async function gitDir(dir: string): Promise<string> {
  return resolve(dir, await git(dir, 'rev-parse', '--git-common-dir'))
}

/**
 * Puts the agent's worktree on `branch`, creating either if needed. New
 * branches start at the project's current commit. The worktree must be clean.
 */
export async function useWorktree(project: string, worktree: string, branch: string): Promise<void> {
  const exists = (await git(project, 'branch', '--list', branch)) !== ''
  const head = await git(project, 'rev-parse', 'HEAD')
  const target = exists ? [branch] : ['-b', branch, head]
  if (existsSync(worktree)) {
    await git(worktree, ...OURS, 'checkout', '--quiet', ...target)
    return
  }
  await git(project, 'worktree', 'prune')
  await mkdir(dirname(worktree), { recursive: true })
  await git(project, ...OURS, 'worktree', 'add', '--quiet', ...(exists ? [worktree, branch] : ['-b', branch, worktree, head]))
}

/** Merges into the project folder. Returns the new commit, or null when git refused; the folder is then unchanged. */
export async function mergeBranch(project: string, branch: string, message: string): Promise<string | null> {
  try {
    await git(project, ...OURS, 'merge', '--quiet', '--no-ff', '-m', message, branch)
  } catch (error) {
    if (error instanceof UserError) throw error
    await git(project, 'merge', '--abort').catch(() => {}) // Nothing to abort if it never started.
    return null
  }
  return git(project, 'rev-parse', 'HEAD')
}

/** Leaves the branch so it can be deleted once its work is in the project. */
export async function retireBranch(worktree: string, branch: string): Promise<void> {
  await git(worktree, ...OURS, 'checkout', '--quiet', '--detach')
  await git(worktree, 'branch', '--quiet', '-D', branch)
}

/**
 * Brings the project's newer commits into a task branch. Returns true when both
 * sides changed the same lines: the files then hold conflict markers to sort out.
 */
export async function catchUp(worktree: string, commit: string): Promise<boolean> {
  try {
    await git(worktree, ...OURS, 'merge', '--quiet', '-m', 'Catch up with the project', commit)
    return false
  } catch (error) {
    if ((await git(worktree, 'ls-files', '--unmerged')) !== '') return true
    throw error
  }
}

/**
 * Makes the folder look like it did at `commit`, as a new commit on top. Nothing is
 * lost, so this can be undone the same way. The folder must have no unsaved changes.
 * Returns null when it already looks like that.
 */
export async function restore(dir: string, commit: string, message: string): Promise<string | null> {
  const files = async (...args: string[]) => (await git(dir, ...args)).split('\0').filter(Boolean)
  if ((await files('diff', '--name-only', '-z', 'HEAD', commit)).length === 0) return null
  // Git would silently replace a file it ignores, such as one with the user's passwords.
  const tracked = new Set((await files('ls-files', '-z')).map((f) => f.toLowerCase()))
  const inTheWay = (await files('diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', 'HEAD', commit))
    .find((f) => existsSync(join(dir, f)) && !tracked.has(f.toLowerCase()))
  if (inTheWay) throw new UserError(`The file “${inTheWay}” is in the way. Move it out of the project folder, then try again.`)
  await git(dir, ...OURS, 'read-tree', '-m', '-u', 'HEAD', commit)
  await git(dir, ...OURS, 'commit', '--quiet', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}

export async function hasConflictMarkers(dir: string): Promise<boolean> {
  try {
    return (await git(dir, 'grep', '--untracked', '-lE', '^(<{7}|>{7}) ')) !== ''
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false // git grep: nothing found
    throw error
  }
}

export async function removeWorktree(project: string, worktree: string): Promise<void> {
  await git(project, 'worktree', 'remove', '--force', worktree)
}
