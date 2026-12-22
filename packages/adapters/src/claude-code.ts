import { Cli } from './cli'
import { isObject, number, object, oneLine, text, type Json } from './json'
import { CliRun, lines, shownPath } from './run'
import { describeTeamTool, TEAM, TEAM_TOKEN } from './team'
import type { AgentAdapter, AgentEvent, AgentRun, RunResult, SetupStatus, SignIn, StartOptions, UsageLimit } from './types'

// Flags checked against `claude --help` and real output of version 2.1.353. See DECISIONS.md.

/** Only what building a project needs. Leaves out scheduling, plugins and reaching the user's other sessions. */
const TOOLS = ['Read', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'WebSearch']
/** For a conversation: reading and searching only. Names checked against the init message of 2.1.353. */
const READ_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch']

/** Package registries an install command needs. Everything else on the network is blocked for shell commands. */
const ALLOWED_HOSTS = [
  'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org',
  'crates.io', 'static.crates.io', 'index.crates.io'
]

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id = 'claude-code'
  readonly name = 'Claude Code'
  readonly note = null
  private readonly cli: Cli
  /** Claude Code reports this only while it works, so it is empty until the first task. */
  private lastUsage: UsageLimit[] = []

  /** `binary` replaces the search for the installed CLI. Used by tests. */
  constructor(binary?: string) {
    this.cli = new Cli({
      command: 'claude',
      install: 'curl -fsSL https://claude.ai/install.sh | bash',
      installWindows: 'irm https://claude.ai/install.ps1 | iex'
    }, binary)
  }

  async status(): Promise<SetupStatus> {
    const [version, auth] = await Promise.all([this.cli.version(), this.cli.capture(['auth', 'status', '--json'])])
    if (!version || !auth) return { installed: false, version: null, signedIn: false, billing: null }
    return { installed: true, version, ...parseAuth(auth.stdout) }
  }

  install(): Promise<void> { return this.cli.install() }
  async signIn(): Promise<SignIn> { return this.cli.signIn(['auth', 'login']) }
  async start(options: StartOptions): Promise<AgentRun> {
    return new ClaudeRun(this.cli.require(), options, (usage) => { this.lastUsage = usage })
  }

  async usage(): Promise<UsageLimit[]> { return this.lastUsage }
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
    '--include-partial-messages',
    // File edits inside the work folder are fine; anything that would ask is refused.
    '--permission-mode', 'acceptEdits',
    '--permission-prompts', 'none',
    // A project's own settings could start hooks or servers without asking, so none are loaded.
    '--setting-sources', '',
    '--strict-mcp-config',
    '--tools', (o.readOnly ? READ_TOOLS : TOOLS).join(','),
    '--settings', JSON.stringify(settings),
    '--append-system-prompt', o.instructions,
    ...(o.team ? [
      '--mcp-config', JSON.stringify({
        mcpServers: { [TEAM]: { type: 'http', url: o.team.url, headers: { Authorization: `Bearer \${${TEAM_TOKEN}}` } } }
      }),
      '--allowedTools', `mcp__${TEAM}`
    ] : []),
    // It reads pictures from there by itself, and makes large ones smaller.
    ...(o.readDirs?.length ? ['--add-dir', ...o.readDirs] : []),
    ...(o.resume ? ['--resume', o.resume] : [])
  ]
}

class ClaudeRun extends CliRun {
  private readonly workdir: string
  private readonly readDirs: string[]
  private readonly onUsage: (usage: UsageLimit[]) => void
  /** The message being written, as far as it has come. */
  private typing = ''

  constructor(file: string, options: StartOptions, onUsage: (usage: UsageLimit[]) => void) {
    super('Claude Code', file, buildArgs(options), options.workdir, options.team && { [TEAM_TOKEN]: options.team.token })
    this.workdir = options.workdir
    this.readDirs = options.readDirs ?? []
    this.onUsage = onUsage
    lines(this.child.stdout, (line) => this.read(line))
    void this.send(options.prompt)
  }

  async send(message: string): Promise<boolean> {
    if (this.ended || !this.child.stdin.writable) return false
    const line = { type: 'user', message: { role: 'user', content: message }, parent_tool_use_id: null }
    this.child.stdin.write(`${JSON.stringify(line)}\n`)
    return true
  }

  private read(line: string): void {
    let message: unknown
    try { message = JSON.parse(line) } catch { return }
    const piece = parsePiece(message)
    if (piece !== null) {
      this.typing = piece === 'new' ? '' : this.typing + piece.text
      if (this.typing.trim()) this.events.push({ type: 'typing', text: this.typing })
      return
    }
    const parsed = parseMessage(message, this.workdir, this.readDirs)
    for (const event of parsed.events) this.events.push(event)
    if (parsed.usage?.length) this.onUsage(parsed.usage)
    if (parsed.result) {
      this.result = parsed.result
      // Closing the input tells the CLI to exit, unless a sent message is still queued.
      if (!parsed.queued) this.child.stdin.end()
    }
  }
}

/** Part of a message that is still being written: the start of a new block, or more of its text. Null for anything else. */
export function parsePiece(m: unknown): 'new' | { text: string } | null {
  if (!isObject(m) || m.type !== 'stream_event' || m.parent_tool_use_id) return null
  const event = object(m.event)
  if (event.type === 'content_block_start') return 'new'
  const delta = object(event.delta)
  return event.type === 'content_block_delta' && delta.type === 'text_delta' ? { text: String(delta.text) } : null
}

interface Parsed { events: AgentEvent[]; usage?: UsageLimit[]; result?: RunResult; queued?: boolean }

/** Turns one line of the CLI's output into Ensemble events. Unknown lines are ignored. */
export function parseMessage(m: unknown, workdir: string, readDirs: string[] = []): Parsed {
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
        events.push({ type: 'tool', id: String(block.id), name, summary: describeTool(name, isObject(block.input) ? block.input : {}, workdir, readDirs) })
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
    return { events: [{ type: 'limit', state, resetsAt: number(resetsAt) }], usage: parseWindows(object(m.rate_limit_info.unifiedWindows)) }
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

const WINDOWS = { five_hour: '5-hour limit', seven_day: 'Weekly limit' }

/** Utilization runs from 0 to 1. This field is not in the docs, so it may go missing. */
function parseWindows(windows: Json): UsageLimit[] {
  return Object.entries(WINDOWS).flatMap(([key, name]) => {
    const used = number(object(windows[key]).utilization)
    return used === null ? [] : [{ name, usedPercent: used * 100, resetsAt: number(object(windows[key]).resetsAt) }]
  })
}

/** A short line for people who do not read code. */
function describeTool(name: string, input: Json, workdir: string, readDirs: string[]): string {
  const path = text(input.file_path) ?? text(input.notebook_path)
  const file = path ? shownPath(path, workdir, readDirs) : 'a file'
  if (name.startsWith(`mcp__${TEAM}__`)) return describeTeamTool(name.slice(`mcp__${TEAM}__`.length), input)
  switch (name) {
    case 'Read': return `Reading ${file}`
    case 'Write': return `Writing ${file}`
    case 'Edit':
    case 'NotebookEdit': return `Changing ${file}`
    case 'Bash': return text(input.description) ?? `Running ${oneLine(text(input.command) ?? 'a command')}`
    case 'WebSearch': return `Searching the web for “${text(input.query) ?? ''}”`
    default: return `Using ${name}`
  }
}
