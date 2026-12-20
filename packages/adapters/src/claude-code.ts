import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, relative, isAbsolute } from 'node:path'
import { createInterface } from 'node:readline'
import { capture, Channel, killTree, spawnCli } from './process'
import type { AgentAdapter, AgentEvent, AgentRun, RunResult, SetupStatus, SignIn, StartOptions } from './types'

// Flags checked against `claude --help` and real output of version 2.1.353. See DECISIONS.md.

const windows = process.platform === 'win32'

/** Only what building a project needs. Leaves out scheduling, plugins and reaching the user's other sessions. */
const TOOLS = ['Read', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'WebSearch']

/** Package registries an install command needs. Everything else on the network is blocked for shell commands. */
const ALLOWED_HOSTS = [
  'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org',
  'crates.io', 'static.crates.io', 'index.crates.io'
]

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id = 'claude-code'
  readonly name = 'Claude Code'
  private readonly override: string | undefined

  /** `binary` replaces the search for the installed CLI. Used by tests. */
  constructor(binary?: string) {
    this.override = binary
  }

  async status(): Promise<SetupStatus> {
    const file = this.find()
    const missing: SetupStatus = { installed: false, version: null, signedIn: false, billing: null }
    if (!file) return missing
    const [version, auth] = await Promise.all([
      capture(file, ['--version'], 15_000),
      capture(file, ['auth', 'status', '--json'], 15_000)
    ])
    if (version.code !== 0) return missing
    return { installed: true, version: version.stdout.trim().split(' ')[0] ?? null, ...parseAuth(auth.stdout) }
  }

  async install(): Promise<void> {
    const result = windows
      ? await capture('powershell.exe', ['-NoProfile', '-Command', 'irm https://claude.ai/install.ps1 | iex'], 600_000)
      : await capture('/bin/bash', ['-c', 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash'], 600_000)
    if (result.code !== 0 || !this.find()) {
      throw new Error(`Claude Code installer failed (${result.code}): ${result.stderr.slice(-500)}`)
    }
  }

  async signIn(): Promise<SignIn> {
    const child = spawnCli(this.require(), ['auth', 'login'])
    let seen = ''
    let gotUrl: (url: string | null) => void
    const url = new Promise<string | null>((resolve) => { gotUrl = resolve })
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      seen = (seen + chunk).slice(-8000)
      const match = /https:\/\/\S+(?=\s)/.exec(seen)
      if (match) gotUrl(match[0])
    })
    child.stderr.resume()
    const done = new Promise<void>((resolve) => {
      const end = () => { gotUrl(null); resolve() }
      child.once('close', end)
      child.once('error', end)
    })
    return { url, done, cancel: () => killTree(child) }
  }

  async start(options: StartOptions): Promise<AgentRun> {
    return new ClaudeRun(this.require(), options)
  }

  private require(): string {
    const file = this.find()
    if (!file) throw new Error('Claude Code is not installed')
    return file
  }

  /** Apps opened from the Dock get a short PATH, so the usual install places are checked too. */
  private find(): string | null {
    if (this.override) return this.override
    const home = homedir()
    const dirs = [
      join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin',
      ...(process.env.PATH ?? '').split(delimiter)
    ]
    for (const dir of dirs) {
      if (!isAbsolute(dir)) continue
      const file = join(dir, windows ? 'claude.exe' : 'claude')
      try { accessSync(file, constants.X_OK); return file } catch { /* keep looking */ }
    }
    return null
  }
}

/** Reads only the two fields needed. The account's email and ids are ignored on purpose. */
export function parseAuth(json: string): Pick<SetupStatus, 'signedIn' | 'billing'> {
  try {
    const { loggedIn, authMethod } = JSON.parse(json) as { loggedIn?: boolean; authMethod?: string }
    if (!loggedIn) return { signedIn: false, billing: null }
    return { signedIn: true, billing: authMethod === 'claude.ai' || authMethod === 'oauth_token' ? 'plan' : 'per_use' }
  } catch {
    return { signedIn: false, billing: null }
  }
}

export function buildArgs(o: StartOptions): string[] {
  const settings = {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: ALLOWED_HOSTS },
      filesystem: { denyWrite: o.protectedPaths }
    }
  }
  return [
    '--print', '--verbose',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    // File edits inside the work folder are fine; anything that would ask is refused.
    '--permission-mode', 'acceptEdits',
    '--permission-prompts', 'none',
    // A project's own settings could start hooks or servers without asking, so none are loaded.
    '--setting-sources', '',
    '--strict-mcp-config',
    '--tools', TOOLS.join(','),
    '--settings', JSON.stringify(settings),
    '--append-system-prompt', o.instructions,
    ...(o.resume ? ['--resume', o.resume] : [])
  ]
}

class ClaudeRun implements AgentRun {
  private readonly events = new Channel<AgentEvent>()
  private readonly child
  private readonly workdir: string
  private result: RunResult | null = null
  private stopping = false
  private ended = false
  private stderr = ''

  constructor(file: string, options: StartOptions) {
    this.workdir = options.workdir
    this.child = spawnCli(file, buildArgs(options), { cwd: options.workdir })
    createInterface({ input: this.child.stdout }).on('line', (line) => this.read(line))
    this.child.stderr.setEncoding('utf8').on('data', (s: string) => { this.stderr = (this.stderr + s).slice(-4000) })
    this.child.once('error', (error) => this.finish(error.message))
    this.child.once('close', (code) => this.finish(this.stderr.trim() || `Claude Code ended unexpectedly (code ${code}).`))
    this.send(options.prompt)
  }

  stream(): AsyncIterable<AgentEvent> { return this.events }
  status(): 'running' | 'finished' { return this.ended ? 'finished' : 'running' }

  send(message: string): void {
    if (this.ended) return
    const line = { type: 'user', message: { role: 'user', content: message }, parent_tool_use_id: null }
    this.child.stdin.write(`${JSON.stringify(line)}\n`)
  }

  stop(): void {
    if (this.ended) return
    this.stopping = true
    killTree(this.child)
  }

  private read(line: string): void {
    let message: unknown
    try { message = JSON.parse(line) } catch { return }
    const parsed = parseMessage(message, this.workdir)
    for (const event of parsed.events) this.events.push(event)
    if (parsed.result) {
      this.result = parsed.result
      // Closing the input tells the CLI to exit, unless a sent message is still queued.
      if (!parsed.queued) this.child.stdin.end()
    }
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

interface Parsed { events: AgentEvent[]; result?: RunResult; queued?: boolean }
type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const number = (v: unknown): number | null => (typeof v === 'number' ? v : null)

/** Turns one line of the CLI's output into Ensemble events. Unknown lines are ignored. */
export function parseMessage(m: unknown, workdir: string): Parsed {
  if (!isObject(m)) return { events: [] }
  const content = isObject(m.message) && Array.isArray(m.message.content) ? m.message.content.filter(isObject) : []

  if (m.type === 'system' && m.subtype === 'init') {
    return { events: [{ type: 'started', externalId: String(m.session_id), model: text(m.model), cliVersion: text(m.claude_code_version) }] }
  }
  if (m.type === 'system' && m.subtype === 'permission_denied') {
    return { events: [{ type: 'denied', tool: text(m.tool_name) ?? 'A tool', reason: text(m.message) ?? '' }] }
  }
  if (m.type === 'assistant' && !m.parent_tool_use_id) {
    const events: AgentEvent[] = []
    for (const block of content) {
      const said = block.type === 'text' ? text(block.text) : null
      if (said) events.push({ type: 'text', text: said })
      if (block.type === 'tool_use') {
        const name = String(block.name)
        events.push({ type: 'tool', id: String(block.id), name, summary: describeTool(name, isObject(block.input) ? block.input : {}, workdir) })
      }
    }
    return { events }
  }
  if (m.type === 'user' && !m.parent_tool_use_id) {
    return {
      events: content.filter((b) => b.type === 'tool_result')
        .map((b) => ({ type: 'tool_result', id: String(b.tool_use_id), ok: b.is_error !== true }))
    }
  }
  if (m.type === 'rate_limit_event' && isObject(m.rate_limit_info)) {
    const { status, resetsAt } = m.rate_limit_info
    const state = status === 'rejected' ? 'reached' : status === 'allowed_warning' ? 'near' : 'ok'
    return { events: [{ type: 'limit', state, resetsAt: number(resetsAt) }] }
  }
  if (m.type === 'result') {
    const usage = isObject(m.usage) ? m.usage : {}
    const ok = m.subtype === 'success' && m.is_error !== true
    const errors = Array.isArray(m.errors) ? m.errors.filter((e) => typeof e === 'string').join('\n') : ''
    return {
      events: [],
      queued: (number(m.queued_turn_count) ?? 0) > 0,
      result: {
        outcome: ok ? 'ok' : 'failed',
        message: text(m.result) ?? text(errors) ?? (ok ? 'Done.' : 'Claude Code could not finish.'),
        inputTokens: number(usage.input_tokens),
        outputTokens: number(usage.output_tokens)
      }
    }
  }
  return { events: [] }
}

/** A short line for people who do not read code. */
function describeTool(name: string, input: Json, workdir: string): string {
  const path = text(input.file_path) ?? text(input.notebook_path)
  const file = path ? relative(workdir, path) || path : 'a file'
  switch (name) {
    case 'Read': return `Reading ${file}`
    case 'Write': return `Writing ${file}`
    case 'Edit':
    case 'NotebookEdit': return `Changing ${file}`
    case 'Bash': return text(input.description) ?? `Running ${(text(input.command) ?? 'a command').slice(0, 120)}`
    case 'WebSearch': return `Searching the web for “${text(input.query) ?? ''}”`
    default: return `Using ${name}`
  }
}
