import { relative } from 'node:path'
import { Cli } from './cli'
import { list, number, object, oneLine, text, type Json } from './json'
import { killTree, spawnCli } from './process'
import { Rpc } from './rpc'
import { CliRun } from './run'
import { describeTeamTool, TEAM, TEAM_TOKEN } from './team'
import type { AgentAdapter, AgentEvent, AgentRun, SetupStatus, SignIn, StartOptions, UsageLimit } from './types'

// Checked against codex-cli 0.179.0: its generated protocol types, and real signed-out output.

const CLIENT = { clientInfo: { name: 'ensemble', title: 'Ensemble', version: '0.1.1' } }

export class CodexAdapter implements AgentAdapter {
  readonly id = 'codex'
  readonly name = 'Codex'
  readonly note = 'OpenAI lists Codex outside its desktop app from ChatGPT Plus upwards. A free account has worked too, but OpenAI may change that.'
  private readonly cli: Cli

  constructor(binary?: string) {
    this.cli = new Cli({
      command: 'codex',
      install: 'curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh',
      installWindows: '$env:CODEX_NON_INTERACTIVE=1; irm https://chatgpt.com/codex/install.ps1 | iex'
    }, binary)
  }

  async status(): Promise<SetupStatus> {
    const [version, login] = await Promise.all([this.cli.version(), this.cli.capture(['login', 'status'])])
    if (!version || !login) return { installed: false, version: null, signedIn: false, billing: null }
    const signedIn = login.code === 0
    const plan = /chatgpt/i.test(login.stdout + login.stderr)
    return { installed: true, version, signedIn, billing: signedIn ? (plan ? 'plan' : 'per_use') : null }
  }

  install(): Promise<void> { return this.cli.install() }
  async signIn(): Promise<SignIn> { return this.cli.signIn(['login']) }
  async start(options: StartOptions): Promise<AgentRun> { return new CodexRun(this.cli.require(), options) }

  async usage(): Promise<UsageLimit[]> {
    const child = spawnCli(this.cli.require(), ['app-server'])
    child.stderr.resume()
    const timer = setTimeout(() => killTree(child), 15_000)
    try {
      const rpc = new Rpc(child, { onNotification: () => {}, onRequest: () => { throw new Error('Not supported') } })
      await rpc.call('initialize', CLIENT)
      rpc.notify('initialized')
      return parseLimits(object((await rpc.call('account/rateLimits/read')).rateLimits))
    } finally {
      clearTimeout(timer)
      killTree(child)
    }
  }
}

export function parseLimits(snapshot: Json): UsageLimit[] {
  return [snapshot.primary, snapshot.secondary].map(object).flatMap((window) => {
    const usedPercent = number(window.usedPercent)
    if (usedPercent === null) return []
    const minutes = number(window.windowDurationMins)
    const name = minutes === null ? 'Plan limit'
      : minutes === 10080 ? 'Weekly limit'
        : minutes >= 1440 ? `${Math.round(minutes / 1440)}-day limit` : `${Math.round(minutes / 60)}-hour limit`
    return [{ name, usedPercent, resetsAt: number(window.resetsAt) }]
  })
}

class CodexRun extends CliRun {
  private readonly rpc: Rpc
  private readonly options: StartOptions
  private threadId = ''
  private turnId = ''
  private lastText = ''
  private typing = { item: '', text: '' }
  private tokens = { inputTokens: null as number | null, outputTokens: null as number | null }

  constructor(file: string, options: StartOptions) {
    super('Codex', file, ['app-server'], options.workdir, options.team && { [TEAM_TOKEN]: options.team.token })
    this.options = options
    this.rpc = new Rpc(this.child, {
      onNotification: (method, params) => this.read(method, params),
      // Approvals are off, so nothing should ask. If something does, the answer is no.
      onRequest: () => { throw new Error('Nobody can answer during a task') }
    })
    this.begin().catch((error: Error) => this.fail(error.message))
  }

  send(message: string): Promise<boolean> {
    if (this.ended || !this.turnId) return Promise.resolve(false)
    return this.rpc.call('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input: input(message) })
      .then(() => true, () => false)
  }

  private async begin(): Promise<void> {
    const { workdir, instructions, prompt, resume, team } = this.options
    await this.rpc.call('initialize', CLIENT)
    this.rpc.notify('initialized')
    const settings = {
      cwd: workdir, approvalPolicy: 'never', developerInstructions: instructions,
      // Asking for write access here would mark the folder as trusted in the user's own Codex settings.
      sandbox: 'read-only',
      // For this thread only: nothing is written to the user's own Codex settings.
      ...(team ? { config: { mcp_servers: { [TEAM]: { url: team.url, bearer_token_env_var: TEAM_TOKEN, default_tools_approval_mode: 'approve' } } } } : {})
    }
    const opened = resume
      ? await this.rpc.call('thread/resume', { threadId: resume, excludeTurns: true, ...settings })
      : await this.rpc.call('thread/start', settings)
    const thread = object(opened.thread)
    this.threadId = String(thread.id)
    this.events.push({ type: 'started', externalId: this.threadId, model: text(opened.model), cliVersion: text(thread.cliVersion) })
    const started = await this.rpc.call('turn/start', {
      threadId: this.threadId,
      input: [...input(prompt), ...(this.options.images ?? []).map((path) => ({ type: 'localImage', path }))],
      // Write access for this turn: the work folder and the system's own temp folder, no network.
      // A conversation may only read.
      sandboxPolicy: this.options.readOnly
        ? { type: 'readOnly', networkAccess: false }
        : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: true }
    })
    this.turnId = String(object(started.turn).id)
  }

  private read(method: string, params: Json): void {
    if (params.threadId !== this.threadId) return // A helper agent's own thread.
    if (method === 'item/agentMessage/delta') {
      const item = String(params.itemId)
      this.typing = { item, text: (item === this.typing.item ? this.typing.text : '') + String(params.delta ?? '') }
      if (this.typing.text.trim()) this.events.push({ type: 'typing', text: this.typing.text })
    }
    if (method === 'item/started' || method === 'item/completed') {
      const event = parseItem(object(params.item), method === 'item/completed', this.options.workdir)
      if (event?.type === 'text') this.lastText = event.text
      if (event) this.events.push(event)
    }
    if (method === 'thread/tokenUsage/updated') {
      const total = object(object(params.tokenUsage).total)
      this.tokens = { inputTokens: number(total.inputTokens), outputTokens: number(total.outputTokens) }
    }
    if (method === 'turn/completed') {
      const turn = object(params.turn)
      const ok = turn.status === 'completed'
      const problem = text(object(turn.error).message) ?? 'Codex could not finish.'
      if (object(turn.error).codexErrorInfo === 'usageLimitExceeded') this.events.push({ type: 'limit', state: 'reached', resetsAt: null })
      this.complete({ outcome: ok ? 'ok' : 'failed', message: ok ? this.lastText || 'Done.' : problem, ...this.tokens })
    }
  }
}

const input = (message: string) => [{ type: 'text', text: message, text_elements: [] }]

export function parseItem(item: Json, completed: boolean, workdir: string): AgentEvent | null {
  const id = String(item.id)
  if (item.type === 'agentMessage') {
    const said = text(item.text)
    return completed && said ? { type: 'text', text: said } : null
  }
  const summary = describe(item, workdir)
  if (!summary) return null
  if (!completed) return { type: 'tool', id, name: String(item.type), summary }
  return { type: 'tool_result', id, ok: item.status !== 'failed' && item.status !== 'declined' }
}

function describe(item: Json, workdir: string): string | null {
  switch (item.type) {
    case 'commandExecution': return `Running ${oneLine(text(item.command) ?? 'a command')}`
    case 'fileChange': {
      const files = list(item.changes).map((c) => relative(workdir, String(c.path)) || String(c.path))
      return `Changing ${files.slice(0, 3).join(', ') || 'files'}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`
    }
    case 'webSearch': return `Searching the web for “${text(item.query) ?? ''}”`
    case 'mcpToolCall':
      return item.server === TEAM ? describeTeamTool(String(item.tool), object(item.arguments)) : `Using ${text(item.tool) ?? 'a tool'}`
    default: return null
  }
}
