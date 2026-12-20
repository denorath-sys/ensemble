import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { UserError } from './types'

const run = promisify(execFile)

/** Commits are made as Ensemble, so the app works without a git identity set up. */
const IDENTITY = ['-c', 'user.name=Ensemble', '-c', 'user.email=ensemble@localhost', '-c', 'commit.gpgsign=false']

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
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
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
  await git(dir, ...IDENTITY, 'commit', '--quiet', '--allow-empty', '--no-verify', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}
