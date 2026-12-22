import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { basename, isAbsolute, relative } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'
import { Channel, killTree, spawnCli } from './process'
import type { AgentEvent, AgentRun, RunResult } from './types'

export function lines(stream: Readable, onLine: (line: string) => void): void {
  createInterface({ input: stream }).on('line', onLine)
}

/** A file as the user knows it: by its name when they attached it, by its whole path when it is outside the work folder. */
export function shownPath(path: string, workdir: string, readDirs: string[] = []): string {
  const outside = (dir: string) => { const rest = relative(dir, path); return isAbsolute(rest) || /^\.\.([\\/]|$)/.test(rest) }
  if (!isAbsolute(path) || !outside(workdir)) return relative(workdir, path) || path
  return readDirs.some((dir) => !outside(dir)) ? basename(path) : path
}

/** What all runs share: one process, an event stream, and exactly one closing event. */
export abstract class CliRun implements AgentRun {
  protected readonly events = new Channel<AgentEvent>()
  protected readonly child: ChildProcessWithoutNullStreams
  protected result: RunResult | null = null
  protected ended = false
  private stopping = false
  private stderr = ''

  constructor(name: string, file: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
    this.child = spawnCli(file, args, { cwd, env: { ...process.env, ...env } })
    this.child.stderr.setEncoding('utf8').on('data', (s: string) => { this.stderr = (this.stderr + s).slice(-4000) })
    this.child.once('error', (error) => this.finish(error.message))
    this.child.once('close', (code) => this.finish(this.stderr.trim() || `${name} ended unexpectedly (code ${code}).`))
  }

  abstract send(message: string): Promise<boolean>
  stream(): AsyncIterable<AgentEvent> { return this.events }
  status(): 'running' | 'finished' { return this.ended ? 'finished' : 'running' }

  stop(): void {
    if (this.ended) return
    this.stopping = true
    killTree(this.child)
  }

  /** Records the result, then ends the process. The closing event follows when it has gone. */
  protected complete(result: RunResult): void {
    if (this.ended || this.result) return
    this.result = result
    killTree(this.child)
  }

  protected fail(message: string): void {
    this.complete({ outcome: 'failed', message, inputTokens: null, outputTokens: null })
  }

  private finish(problem: string): void {
    if (this.ended) return
    this.ended = true
    const none = { inputTokens: null, outputTokens: null }
    const result: RunResult = this.stopping
      ? { ...none, ...this.result, outcome: 'stopped', message: 'Stopped.' }
      : (this.result ?? { ...none, outcome: 'failed', message: problem })
    this.events.push({ type: 'finished', ...result })
    this.events.close()
  }
}
