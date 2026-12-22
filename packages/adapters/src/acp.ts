import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, isAbsolute, relative, resolve } from 'node:path'
import { checkAccount, signInThrough, type Launch } from './acp-account'
import type { InstalledAgent } from './catalog'
import { Cli } from './cli'
import { isObject, list, number, object, oneLine, text, type Json } from './json'
import { Rpc, RpcError } from './rpc'
import { CliRun, shownPath } from './run'
import { canConfine, confine } from './sandbox'
import { describeTeamTool, TEAM } from './team'
import type { AgentAdapter, AgentEvent, AgentRun, SetupStatus, SignIn, StartOptions, UsageLimit } from './types'

// The Agent Client Protocol: one way to drive many agents. https://agentclientprotocol.com
// Checked with Antigravity CLI 1.6.1 (signed out) and OpenCode 2.6.6 (real tasks).

export interface Preset {
  id: string
  name: string
  note: string | null
  cli: ConstructorParameters<typeof Cli>[0]
  args: string[]
  env?: Record<string, string>
  /** Added where Ensemble's own sandbox is not available. */
  fallbackArgs?: string[]
  /** The agent has a sandbox of its own for shell commands, switched on by fallbackArgs. */
  ownSandbox: boolean
  dataDirs: string[]
  settings: string[]
  /** Null when it works without an account. 'protocol': signed in through ACP itself. */
  account: { status: string[]; signIn: string[] } | null | 'protocol'
  /** Started from the catalogue: always this program, with these arguments first. */
  launch?: Launch & { version: string }
  /** Its data folders are not known, so it gets a home folder of its own, also for signing in. */
  ownHome?: string
  /** The command that reports how much of the plan is used. */
  usage?: { args: string[]; parse: (output: unknown) => UsageLimit[] }
  /** Picks a model from those offered. Null means none is suitable. */
  chooseModel?: (offered: string[]) => string | null
}

export const ANTIGRAVITY: Preset = {
  id: 'antigravity',
  name: 'Antigravity',
  note: 'Google’s agent for Gemini models. On personal plans Google may use your work to improve its products, unless you turn that off in Antigravity’s settings.',
  cli: {
    command: 'agy',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    installWindows: 'irm https://antigravity.google/cli/install.ps1 | iex'
  },
  args: ['acp'],
  fallbackArgs: ['--sandbox'],
  ownSandbox: true,
  dataDirs: ['.gemini', '.cache/antigravity'],
  settings: ['.gemini/config', '.gemini/settings.json', '.gemini/antigravity-cli/settings.json'],
  account: { status: ['login', '--status'], signIn: ['login'] },
  usage: { args: ['usage', '--json'], parse: parseAntigravityUsage }
}

export const OPENCODE: Preset = {
  id: 'opencode',
  name: 'OpenCode',
  note: 'Uses free models, without an account. Your project is sent to the model’s provider, and some of them use it to improve their models.',
  cli: { command: 'opencode', install: 'curl -fsSL https://opencode.ai/install | bash -s -- --no-modify-path', dirs: ['.opencode/bin'] },
  args: ['acp'],
  env: {
    // A project's own settings could start programs, so they are not loaded.
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { bash: 'ask', external_directory: 'ask' } })
  },
  ownSandbox: false,
  dataDirs: ['.local/share/opencode', '.local/state/opencode', '.cache/opencode'],
  settings: [],
  account: null,
  // Only free models: anything else could bill per use. The first choice states that it keeps and trains on nothing.
  chooseModel: (offered) => offered.find((m) => /^opencode\/deepseek-.*-free$/.test(m))
    ?? offered.find((m) => /^opencode\/(big-pickle|.*-free)$/.test(m)) ?? null
}

/** An agent from the catalogue. Ensemble knows only what the registry and the protocol say about it. */
export function catalogPreset(agent: InstalledAgent): Preset {
  const { entry } = agent
  return {
    id: entry.id,
    name: entry.name,
    note: `From the ACP catalogue, made by ${entry.makers || 'its makers'}. Whether it uses your plan or bills per use depends on how you set it up with ${entry.name}.`,
    cli: { command: agent.file, install: '' },
    args: [],
    ownSandbox: false,
    dataDirs: [],
    settings: [],
    ownHome: agent.home,
    account: 'protocol',
    launch: { file: agent.file, args: agent.args, env: { ...agent.env, HOME: agent.home }, version: entry.version }
  }
}

/** Reports what is left, from 1 down to 0. Seen in version 1.6.1 on a Google AI Plus plan. */
export function parseAntigravityUsage(output: unknown): UsageLimit[] {
  const data = object(object(object(output).command).data)
  return list(data.groups).flatMap((group) => list(group.buckets).flatMap((bucket) => {
    const left = number(bucket.remaining_fraction)
    if (left === null) return []
    const window = bucket.window === 'weekly' ? 'weekly limit' : (text(bucket.window) ?? 'limit')
    const reset = Date.parse(String(bucket.reset_time)) / 1000
    return [{ name: `${text(group.name) ?? 'Models'}, ${window}`, usedPercent: (1 - left) * 100, resetsAt: Number.isNaN(reset) ? null : reset }]
  }))
}

export class AcpAdapter implements AgentAdapter {
  readonly id: string
  readonly name: string
  readonly note: string | null
  private readonly preset: Preset
  private readonly cli: Cli

  constructor(preset: Preset, binary?: string) {
    this.preset = preset
    this.id = preset.id
    this.name = preset.name
    this.note = preset.note
    this.cli = new Cli(preset.cli, binary)
  }

  async status(): Promise<SetupStatus> {
    const { account, launch } = this.preset
    if (launch) {
      if (!existsSync(launch.file)) return { installed: false, version: null, signedIn: false, billing: null }
      const found = await checkAccount(launch).catch((error: Error) => { console.error(`${this.name} check failed`, error); return null })
      // Whether it uses a plan or bills per use depends on how the user set it up.
      return { installed: true, version: launch.version, signedIn: found?.signedIn ?? false, billing: null }
    }
    if (account === 'protocol') throw new Error('A catalogue agent needs its launch')
    const [version, login] = await Promise.all([this.cli.version(), account ? this.cli.capture(account.status) : null])
    if (!version) return { installed: false, version: null, signedIn: false, billing: null }
    if (!account) return { installed: true, version, signedIn: true, billing: 'free' }
    const signedIn = login?.code === 0
    return { installed: true, version, signedIn, billing: signedIn ? 'plan' : null }
  }

  install(): Promise<void> {
    if (this.preset.launch) throw new Error('Installed from the catalogue')
    return this.cli.install()
  }

  async signIn(): Promise<SignIn> {
    const { account, launch } = this.preset
    if (launch) {
      const found = await checkAccount(launch)
      const method = found.methods[0]
      if (!method) throw new Error(found.keyOnly ? `${this.name} only works with a key that bills per use.` : `${this.name} offers no way to sign in.`)
      return signInThrough(launch, method)
    }
    if (!account || account === 'protocol') throw new Error(`${this.name} needs no account`)
    return this.cli.signIn(account.signIn)
  }

  async usage(): Promise<UsageLimit[]> {
    if (!this.preset.usage) return []
    const result = await this.cli.capture(this.preset.usage.args)
    const output: unknown = JSON.parse(result?.stdout || '{}')
    return isObject(output) ? this.preset.usage.parse(output) : []
  }

  async start(options: StartOptions): Promise<AgentRun> {
    const { launch } = this.preset
    return new AcpRun(this.preset, launch?.file ?? this.cli.require(), options)
  }
}

class AcpRun extends CliRun {
  private readonly rpc: Rpc
  private readonly preset: Preset
  private readonly options: StartOptions
  private readonly confined: boolean
  private readonly shown = new Set<string>()
  private readonly queue: string[] = []
  private text = ''
  private lastText = ''
  /** Something was refused, and the agent has not said anything since. */
  private cutOff = false

  constructor(preset: Preset, file: string, options: StartOptions) {
    const confined = canConfine()
    const args = [...(preset.launch?.args ?? []), ...preset.args, ...(confined ? [] : (preset.fallbackArgs ?? []))]
    // In a conversation the work folder is protected too, so nothing in it can change.
    const protectedPaths = options.readOnly ? [...options.protectedPaths, options.workdir] : options.protectedPaths
    const command = confined ? confine(file, args, { ...preset, ...options, protectedPaths }) : { file, args }
    super(preset.name, command.file, command.args, options.workdir, { ...preset.launch?.env, ...preset.env })
    this.preset = preset
    this.options = options
    this.confined = confined || preset.ownSandbox
    this.rpc = new Rpc(this.child, {
      onNotification: (method, params) => { if (method === 'session/update') this.read(object(params.update)) },
      onRequest: (method, params) => {
        if (method !== 'session/request_permission') throw new Error('Not supported')
        return this.answer(params)
      }
    })
    this.begin().catch((error: Error) => this.fail(
      error instanceof RpcError && error.code === -32000 ? `${preset.name} is not signed in.` : error.message
    ))
  }

  /** Read once the current turn is over. */
  async send(message: string): Promise<boolean> {
    if (this.ended || this.result) return false
    this.queue.push(message)
    return true
  }

  private async begin(): Promise<void> {
    const { workdir, instructions, prompt, resume, team, readDirs = [], images = [] } = this.options
    const hello = await this.rpc.call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'ensemble', title: 'Ensemble', version: '0.1.1' }
    })
    const can = object(hello.agentCapabilities)
    const canJoin = object(can.mcpCapabilities).http === true
    const place = {
      cwd: workdir,
      ...(readDirs.length && object(can.sessionCapabilities).additionalDirectories ? { additionalDirectories: readDirs } : {}),
      mcpServers: team && canJoin
        ? [{ type: 'http', name: TEAM, url: team.url, headers: [{ name: 'Authorization', value: `Bearer ${team.token}` }] }]
        : []
    }
    const opened = resume
      ? await this.rpc.call('session/resume', { sessionId: resume, ...place })
      : await this.rpc.call('session/new', place)
    const sessionId = resume ?? String(opened.sessionId)
    const model = await this.pickModel(sessionId, opened)
    this.events.push({ type: 'started', externalId: sessionId, model, cliVersion: text(object(hello.agentInfo).version) })

    // The protocol has no place for instructions, so they go in front of the first message.
    this.queue.unshift(`${instructions}\n\n${this.options.readOnly ? 'The user says' : 'Your task'}:\n${prompt}`)
    let pictures = object(can.promptCapabilities).image === true ? await imageBlocks(images) : []
    let inputTokens: number | null = null
    let outputTokens: number | null = null
    let reminders = 0
    for (let next = this.queue.shift(); next; next = this.queue.shift()) {
      const turn = await this.rpc.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: next }, ...pictures] })
      pictures = []
      this.flush()
      const usage = object(turn.usage)
      inputTokens = number(usage.inputTokens)
      outputTokens = number(usage.outputTokens)
      // Some agents end their turn when something is refused, with the work half done.
      if (this.cutOff && reminders++ < MAX_REMINDERS) {
        this.cutOff = false
        this.queue.unshift(GO_ON)
        continue
      }
      if (turn.stopReason !== 'end_turn' || this.cutOff) {
        return this.complete({ outcome: 'failed', message: STOP_REASONS[this.cutOff ? 'cancelled' : String(turn.stopReason)] ?? `${this.preset.name} stopped early.`, inputTokens, outputTokens })
      }
    }
    this.complete({ outcome: 'ok', message: this.lastText || 'Done.', inputTokens, outputTokens })
  }

  private async pickModel(sessionId: string, opened: Json): Promise<string | null> {
    const option = list(opened.configOptions).find((o) => o.id === 'model')
    const current = text(option?.currentValue)
    if (!this.preset.chooseModel) return current
    const wanted = this.preset.chooseModel(list(option?.options).map((o) => String(o.value)))
    if (!wanted) throw new Error(`${this.preset.name} ${this.preset.id === 'opencode' ? 'offers no free model' : 'could not use the chosen model'} right now.`)
    if (wanted !== current) await this.rpc.call('session/set_config_option', { sessionId, configId: 'model', value: wanted })
    return wanted
  }

  private read(update: Json): void {
    if (update.sessionUpdate === 'agent_message_chunk') {
      const content = object(update.content)
      if (content.type !== 'text') return
      this.text += String(content.text)
      if (this.text.trim()) this.events.push({ type: 'typing', text: this.text.trimStart() })
      return
    }
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return
    this.flush()
    for (const event of parseTool(update, this.shown, this.options.workdir, this.options.readDirs)) this.events.push(event)
  }

  /** Text arrives in small pieces. It is complete once the agent moves on to something else. */
  private flush(): void {
    const said = this.text.trim()
    this.text = ''
    if (!said) return
    this.lastText = said
    this.cutOff = false
    this.events.push({ type: 'text', text: said })
  }

  private answer(params: Json): Json {
    const call = object(params.toolCall)
    const options = list(params.options)
    const allowed = isAllowed(call, this.options.workdir, this.confined, this.options.readOnly, this.options.readDirs)
    const option = options.find((o) => o.kind === (allowed ? 'allow_once' : 'reject_once'))
    if (!allowed) {
      this.flush()
      this.cutOff = true
      this.events.push({ type: 'denied', tool: oneLine(text(call.title) ?? 'a tool'), reason: 'Outside what agents may do' })
    }
    return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
  }
}

const PICTURES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
/** Providers refuse larger ones. The agent can still open the file itself. */
const MAX_PICTURE = 3_500_000

async function imageBlocks(paths: string[]): Promise<Json[]> {
  const blocks = await Promise.all(paths.map(async (path) => {
    const mimeType = PICTURES[extname(path).toLowerCase()]
    if (!mimeType || (await stat(path)).size > MAX_PICTURE) return []
    return [{ type: 'image', mimeType, data: (await readFile(path)).toString('base64') }]
  }))
  return blocks.flat()
}

const MAX_REMINDERS = 3
const GO_ON = 'That last action is not allowed here. Continue the task without it. If it cannot be done without it, say so. Finish with your closing summary.'

const STOP_REASONS: Record<string, string> = {
  max_tokens: 'The answer became too long.',
  max_turn_requests: 'The task took too many steps. Try a smaller one.',
  refusal: 'The model refused this task.',
  cancelled: 'The agent stopped after something was not allowed.'
}

const CHANGES = ['edit', 'delete', 'move']
const KNOWN = [...CHANGES, 'execute', 'read', 'search', 'fetch', 'think']

/** Work inside the folder is fine. Commands need a sandbox around them. Everything else is refused. */
export function isAllowed(call: Json, workdir: string, sandboxed: boolean, readOnly = false, readDirs: string[] = []): boolean {
  // Antigravity also offers the tool servers from the user's own settings. Only the team's is fine.
  if (call.name === 'call_mcp_tool') return !readOnly && object(call.rawInput).ServerName === TEAM
  const kind = String(call.kind)
  if (!KNOWN.includes(kind)) return false
  if (readOnly && (kind === 'execute' || CHANGES.includes(kind))) return false
  const places = list(call.locations).map((l) => String(l.path))
  const open = kind === 'read' || kind === 'search' ? [workdir, ...readDirs] : [workdir]
  if (!places.every((path) => open.some((dir) => isInside(resolve(workdir, path), dir)))) return false
  if (kind === 'execute') return sandboxed
  return !CHANGES.includes(kind) || places.length > 0 || sandboxed
}

function isInside(path: string, workdir: string): boolean {
  const rest = relative(workdir, resolve(workdir, path))
  return rest !== '..' && !rest.startsWith('../') && !rest.startsWith('..\\') && !isAbsolute(rest)
}

/** A call is shown once its details are known: the first message about it is often empty. */
export function parseTool(update: Json, shown: Set<string>, workdir: string, readDirs: string[] = []): AgentEvent[] {
  const id = String(update.toolCallId)
  const { status } = update
  const ended = status === 'completed' || status === 'failed'
  const events: AgentEvent[] = []
  if (!shown.has(id) && status !== 'pending' && (update.kind || update.title)) {
    if (isPlumbing(update)) return []
    shown.add(id)
    if (update.kind !== 'think') events.push({ type: 'tool', id, name: text(update.kind) ?? 'other', summary: describe(update, workdir, readDirs) })
  }
  if (ended && shown.has(id)) events.push({ type: 'tool_result', id, ok: status === 'completed' })
  return events
}

/** Antigravity reads a tool's description from its own folder before using it. Not worth showing. */
const isPlumbing = (update: Json): boolean =>
  update.name === 'list_resources' || list(update.locations).some((l) => String(l.path).includes(`/mcp/${TEAM}/`))

/** Which team tool a call uses. Antigravity names it; OpenCode writes a line of code that calls it. */
function teamTool(update: Json): string | null {
  const input = object(update.rawInput)
  if (update.name === 'call_mcp_tool' && input.ServerName === TEAM) return describeTeamTool(String(input.ToolName), object(input.Arguments))
  const used = /\btools\.ensemble\.(\w+)\(/.exec(text(input.code) ?? '')
  if (!used) return null
  const to = /\bto:\s*(["'`])(.*?)\1/.exec(String(input.code))
  return describeTeamTool(used[1]!, to ? { to: to[2] } : {})
}

function describe(update: Json, workdir: string, readDirs: string[]): string {
  const team = teamTool(update)
  if (team) return team
  const path = text(list(update.locations)[0]?.path)
  const file = path ? (relative(workdir, path) ? shownPath(path, workdir, readDirs) : 'the folder') : null
  const title = oneLine(text(update.title) ?? 'a tool')
  switch (update.kind) {
    case 'read': return `Reading ${file ?? title}`
    case 'edit': return `Changing ${file ?? title}`
    case 'delete': return `Deleting ${file ?? title}`
    case 'move': return `Moving ${file ?? title}`
    case 'execute': return `Running ${title}`
    case 'search': return `Searching: ${title}`
    case 'fetch': return `Opening ${title}`
    default: return title === 'execute' ? 'Looking up its tools' : `Using ${title}`
  }
}
