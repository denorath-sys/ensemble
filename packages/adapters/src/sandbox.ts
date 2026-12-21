import { existsSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

// For agents without a sandbox of their own that Ensemble can rely on. macOS only so far.
// The whole program runs inside it, so it may write only to the work folder and its own data.

const SANDBOX = '/usr/bin/sandbox-exec'

/** Keys and other agents' sign-ins. Nothing an agent needs to build a project. */
const SECRETS = ['.ssh', '.aws', '.gnupg', '.netrc', '.config/gh', '.claude.json', '.claude', '.codex', '.gemini', '.local/share/opencode/auth.json']

export interface Confinement {
  workdir: string
  protectedPaths: string[]
  /** The program's own data, from the home folder. */
  dataDirs: string[]
  /** Settings inside dataDirs that could start programs later. Readable, not writable. */
  settings: string[]
  /** A home folder of its own, used instead of the user's. */
  ownHome?: string
}

export function canConfine(): boolean {
  return process.platform === 'darwin' && existsSync(SANDBOX)
}

export function confine(file: string, args: string[], c: Confinement): { file: string; args: string[] } {
  const home = (path: string) => join(homedir(), path)
  const own = c.dataDirs.map(home)
  const hidden = SECRETS.map(home).filter((path) => !own.some((dir) => path === dir || path.startsWith(`${dir}/`)))
  const paths = (list: string[]) => list.map((path) => `(subpath ${quote(real(path))})`).join(' ')
  // Later rules win over earlier ones.
  const profile = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${paths([c.workdir, tmpdir(), ...own])} (regex #"^/dev/"))`,
    ...(c.ownHome ? [`(allow file-write* ${paths([c.ownHome])})`] : []),
    `(deny file-write* ${paths([...c.protectedPaths, ...c.settings.map(home)])})`,
    `(deny file-read* ${paths(hidden)})`,
    // An app opened through the system runs outside this sandbox, so agents cannot open or control any.
    '(deny lsopen) (deny appleevent-send) (deny job-creation)',
    '(deny process-exec* (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl"))',
    `(deny process-exec* ${paths(['/Applications', '/System/Applications', home('Applications')])})`,
    // git and python3 may live inside Xcode.
    '(allow process-exec* (regex #"^/Applications/Xcode[^/]*\\.app/Contents/Developer/"))'
  ].join('\n')
  return { file: SANDBOX, args: ['-p', profile, file, ...args] }
}

const quote = (path: string) => `"${path.replace(/(["\\])/g, '\\$1')}"`

/** The sandbox compares real paths, and /tmp and /var are links on macOS. */
function real(path: string): string {
  try { return realpathSync(path) } catch { return path }
}
