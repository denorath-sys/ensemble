import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptions } from 'node:child_process'
import { spawn as spawnOnWindows } from 'cross-spawn'

const windows = process.platform === 'win32'

/**
 * Starts a CLI in its own process group, so stop() also ends what it started.
 * Windows cannot start npm's `.cmd` launchers or `#!` scripts by itself; cross-spawn does that,
 * quoting each argument for cmd.exe, so arguments are never read as commands.
 */
export function spawnCli(file: string, args: string[], options: SpawnOptions = {}): ChildProcessWithoutNullStreams {
  const start = windows ? spawnOnWindows : spawn
  const child = start(file, args, { ...options, stdio: 'pipe', detached: !windows, windowsHide: true })
  child.stdin.on('error', () => {}) // The CLI may exit before reading everything.
  return child as ChildProcessWithoutNullStreams
}

export function killTree(child: ChildProcessWithoutNullStreams, graceMs = 3000): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  if (windows) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {})
    return
  }
  const signal = (name: NodeJS.Signals) => {
    try { process.kill(-child.pid!, name) } catch { /* already gone */ }
  }
  signal('SIGTERM')
  const timer = setTimeout(() => signal('SIGKILL'), graceMs)
  child.once('close', () => clearTimeout(timer))
}

export interface Output { code: number | null; stdout: string; stderr: string }

export function capture(file: string, args: string[], timeoutMs: number, env?: Record<string, string>): Promise<Output> {
  return new Promise((resolve, reject) => {
    const child = spawnCli(file, args, env ? { env: { ...process.env, ...env } } : {})
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (s: string) => { stdout += s })
    child.stderr.setEncoding('utf8').on('data', (s: string) => { stderr += s })
    child.stdin.end()
    const timer = setTimeout(() => killTree(child, 500), timeoutMs)
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
  })
}

/** An async queue: push from callbacks, read with for-await. */
export class Channel<T> implements AsyncIterable<T> {
  private items: T[] = []
  private closed = false
  private wake: (() => void) | null = null

  push(item: T): void {
    if (this.closed) return
    this.items.push(item)
    this.wake?.()
  }

  close(): void {
    this.closed = true
    this.wake?.()
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    for (;;) {
      while (this.items.length > 0) yield this.items.shift()!
      if (this.closed) return
      await new Promise<void>((resolve) => { this.wake = resolve })
      this.wake = null
    }
  }
}
