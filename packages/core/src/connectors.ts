import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { hasSignIn, signInWithBrowser, StoredSignIn, type OAuthApp } from './oauth'
import { UserError, type ConnectorView } from './types'

// Image, audio and video tools, added as MCP servers. They bill per use, to the user's own account.
// Two ways in: the service's hosted server, signed in with the user's account (the main way), or
// the service's local server with an API key (the backup). Agents never see a key or a token:
// they reach the tools through Ensemble, which asks the user before each paid use.

/** Where keys are kept. The app keeps them in the OS keychain. */
export interface Secrets {
  /** False where no safe store is available. Then keys cannot be saved. */
  available(): boolean
  get(name: string): string | null
  set(name: string, value: string): void
  remove(name: string): void
}

/** A hosted MCP server, signed in to with the user's account. */
export interface HostedService {
  url: string
  /** The permissions asked for at sign-in. */
  scope: string
  /** Only these tools are offered to agents. */
  tools: string[]
  /** Arguments Ensemble sets itself. Agents do not see them. */
  hidden: string[]
  /** Arguments narrowed to these values. */
  only: Record<string, string[]>
  isPaid(tool: string): boolean
  describe(tool: string, args: Record<string, unknown>): string
  /** Arguments as they are sent, with Ensemble's defaults. */
  prepare(tool: string, args: Record<string, unknown>): Record<string, unknown>
  /** What a paid use will cost, asked without making it. */
  estimate(call: CallTool, tool: string, args: Record<string, unknown>): Promise<string | null>
  /** Makes it, and waits until the files are ready. */
  run(call: CallTool, tool: string, args: Record<string, unknown>): Promise<{ text: string; files: { url: string; fallback?: string; name: string }[] }>
  /** Files are only downloaded from these hosts. */
  fileHosts: string[]
}

/** Calls a tool and gives back what it answered, read as JSON where it is. */
export type CallTool = (tool: string, args: Record<string, unknown>) => Promise<unknown>

export interface ConnectorPreset {
  id: string
  name: string
  about: string
  /** Shown wherever it can be used: what it costs, and that it is not the user's plan. */
  cost: string
  /** The main way in, where the service has one. */
  hosted?: HostedService
  // The backup way: the service's own local server, with an API key.
  /** Where the user gets a key. */
  keyUrl: string
  keyName: string
  /** The program that starts the server, and where to get it when it is missing. */
  program: { name: string; url: string; install?: string }
  args: string[]
  env: Record<string, string>
  /** Only these tools are offered to agents. Others, such as phone calls, are left out. */
  tools: string[]
  isPaid(tool: { name: string; description: string }): boolean
  /** For the approval card, in plain words. */
  describe(tool: string, args: Record<string, unknown>): string
}

const said = (args: Record<string, unknown>, key: string) => (typeof args[key] === 'string' ? `“${clip(args[key])}”` : '')
const clip = (text: string, max = 160) => (text.length > max ? `${text.slice(0, max)}…` : text)

const words = (text: unknown) => (typeof text === 'string' ? text : '').toLowerCase().replace(/\[[^\]]*\]/g, ' ').match(/[a-z0-9]+/g)?.slice(0, 5).join('-') || 'file'

/** ElevenLabs' hosted creative server. Checked 2026-12-21 against its docs and a real flow. */
const ELEVENLABS_HOSTED: HostedService = {
  url: 'https://api.elevenlabs.io/v1/mcp-creative',
  scope: 'text_to_speech flows image_video_generation voice_generation user_read',
  tools: ['creative_generate_speech', 'creative_generate_image', 'creative_generate_in_flow', 'creative_list_voices'],
  hidden: ['estimate_only', 'view_state_id', 'flow_id', 'connect_from'],
  only: { node_type: ['sfx', 'music', 'tts', 'image-generation'] },
  isPaid: (tool) => tool.startsWith('creative_generate'),
  describe: (tool, args) => {
    const kind = tool === 'creative_generate_speech' ? 'tts' : tool === 'creative_generate_image' ? 'image-generation' : String(args.node_type ?? '')
    const what = { tts: 'Speak', sfx: 'Make the sound', music: 'Make music', 'image-generation': 'Make the picture' }[kind] ?? 'Make'
    const count = typeof args.generations_count === 'number' && args.generations_count > 1 ? `, ${args.generations_count} versions` : ''
    return `${what} ${said(args, 'prompt')}${count}`
  },
  prepare: (tool, args) => (tool === 'creative_generate_speech' && args.generations_count === undefined ? { ...args, generations_count: 1 } : args),
  estimate: async (call, tool, args) => {
    const credits = findNumber(await call(tool, { ...args, estimate_only: true }), /credit/i)
    return credits === null ? null : `This one costs about ${Math.ceil(credits)} credits.`
  },
  run: async (call, tool, args) => {
    const started = await call(tool, args) as { flow_id?: string; session_ids?: string[] }
    if (!started?.flow_id || !started.session_ids?.length) throw new Error('ElevenLabs did not start it.')
    const until = Date.now() + 15 * 60_000
    for (;;) {
      const status = await call('creative_get_flow_run_status', { flow_id: started.flow_id, session_ids: started.session_ids }) as RunStatus
      if (status.all_completed || status.has_failures) {
        const links = status.generation_links ?? []
        if (links.length === 0) throw new Error('ElevenLabs could not make it.')
        const credits = (status.generations ?? []).reduce((sum, g) => sum + (g.price?.credits ?? 0), 0)
        const name = words(args.prompt)
        return {
          text: `${status.has_failures ? 'Some versions failed. ' : ''}${credits ? `It used ${Math.ceil(credits)} ElevenLabs credits.` : ''}`.trim(),
          files: links.map((l) => ({ url: l.download_url, ...(l.fallback_download_url ? { fallback: l.fallback_download_url } : {}), name: `${name}${extname(new URL(l.download_url).pathname) || '.bin'}` }))
        }
      }
      if (Date.now() > until) throw new Error('ElevenLabs took too long. The result is in your ElevenLabs flows.')
      await new Promise((r) => setTimeout(r, Math.min(30, Math.max(0.05, status.poll_after_seconds ?? 3)) * 1000))
    }
  },
  fileHosts: ['elevenlabsusercontent.com', 'storage.googleapis.com']
}

interface RunStatus {
  all_completed?: boolean; has_failures?: boolean; poll_after_seconds?: number
  generation_links?: { download_url: string; fallback_download_url?: string }[]
  generations?: { price?: { credits?: number } }[]
}

/** The first number under a key that matches, anywhere in an answer. */
function findNumber(value: unknown, key: RegExp): number | null {
  if (!value || typeof value !== 'object') return null
  for (const [k, v] of Object.entries(value)) {
    if (key.test(k) && typeof v === 'number') return v
    const inner = findNumber(v, key)
    if (inner !== null) return inner
  }
  return null
}

export const ELEVENLABS: ConnectorPreset = {
  id: 'elevenlabs',
  name: 'ElevenLabs',
  about: 'Voices, sound effects, music and pictures for your project.',
  cost: 'ElevenLabs bills per use: every voice line, sound, song or picture uses credits from your ElevenLabs account, unlike your AI plans.',
  hosted: ELEVENLABS_HOSTED,
  keyUrl: 'https://elevenlabs.io/app/settings/api-keys',
  keyName: 'ELEVENLABS_API_KEY',
  // ElevenLabs' own server, pinned so that it does not change under the user. Checked 2026-12-21.
  program: { name: 'uvx', url: 'https://docs.astral.sh/uv/', install: 'curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh' },
  args: ['elevenlabs-mcp==0.12.2'],
  // Files come back to Ensemble, which puts them in the agent's folder.
  env: { ELEVENLABS_MCP_OUTPUT_MODE: 'resources' },
  tools: ['text_to_speech', 'text_to_sound_effects', 'compose_music', 'create_composition_plan', 'search_voices', 'get_voice', 'list_models', 'check_subscription'],
  isPaid: (tool) => /COST WARNING/i.test(tool.description),
  describe: (tool, args) => {
    switch (tool) {
      case 'text_to_speech': return `Speak ${said(args, 'text')}`
      case 'text_to_sound_effects': return `Make the sound ${said(args, 'text')}${typeof args.duration_seconds === 'number' ? `, ${args.duration_seconds} s` : ''}`
      case 'compose_music': return `Make music ${said(args, 'prompt')}${typeof args.music_length_ms === 'number' ? `, ${Math.round(args.music_length_ms / 1000)} s` : ''}`
      default: return tool.replace(/_/g, ' ')
    }
  }
}

export interface OfferedTool {
  /** As the agents see it: the connector's id, then the tool's name. */
  name: string
  description: string
  inputSchema: Record<string, unknown>
  paid: boolean
}

type Way = 'account' | 'key'
interface Live { client: Client; tools: OfferedTool[]; way: Way }
interface Row { id: string; ask: number }

/** Folder for files that tools return. Inside the agent's own folder, so they become part of its work. */
export const MEDIA = 'media'
const MAX_FILE = 200 * 1024 * 1024

export class Connectors {
  private readonly db: DatabaseSync
  private readonly secrets: Secrets
  private readonly presets: ConnectorPreset[]
  private readonly find: (program: string) => string | null
  private readonly app: OAuthApp | null
  private readonly open: (url: URL) => void
  private readonly live = new Map<string, Promise<Live>>()
  private readonly problems = new Map<string, string>()
  /** Tools of the connectors that are running. */
  private readonly ready = new Map<string, Live>()
  private readonly signingIn = new Map<string, AbortController>()
  private readonly onChange: () => void

  constructor(options: {
    db: DatabaseSync; secrets: Secrets; presets: ConnectorPreset[]; findProgram: (name: string) => string | null
    /** How Ensemble introduces itself at sign-in. Without it, only keys can be used. */
    oauth?: OAuthApp | null
    /** Opens a sign-in page in the browser. */
    openUrl?: (url: URL) => void
    onChange?: () => void
  }) {
    this.onChange = options.onChange ?? (() => {})
    this.db = options.db
    this.secrets = options.secrets
    this.presets = options.presets
    this.find = options.findProgram
    this.app = options.oauth ?? null
    this.open = options.openUrl ?? (() => { throw new Error('No browser') })
  }

  /** Does not wait for a connector to start: the list is sent again once it has. */
  list(): ConnectorView[] {
    return this.presets.map((p) => {
      const way = this.way(p)
      const hasKey = this.hasKey(p)
      const program = this.find(p.program.name) !== null
      if (way && !this.problems.has(p.id)) void this.start(p).catch(() => {})
      const live = this.ready.get(p.id)
      return {
        id: p.id, name: p.name, about: p.about, cost: p.cost, keyUrl: p.keyUrl,
        account: p.hosted ? { available: !!this.app, signedIn: this.signedIn(p), signingIn: this.signingIn.has(p.id) } : null,
        way,
        program: program ? null : { name: p.program.name === 'uvx' ? 'uv' : p.program.name, url: p.program.url, canInstall: !!p.program.install },
        canSaveKeys: this.secrets.available(),
        hasKey, ask: this.row(p.id)?.ask !== 0,
        tools: (live?.tools ?? []).map((t) => ({ name: t.name, paid: t.paid })),
        starting: !!way && this.live.has(p.id) && !live,
        problem: this.problems.get(p.id) ?? null
      }
    })
  }

  /** Opens the service's sign-in page, and waits until the user is back. */
  async signIn(id: string): Promise<void> {
    const preset = this.preset(id)
    if (!preset.hosted || !this.app) throw new UserError(`Signing in to ${preset.name} is not available in this version. Use a key instead.`)
    if (!this.secrets.available()) throw new UserError('This computer has no safe place for sign-ins, so Ensemble cannot keep one.')
    this.signingIn.get(id)?.abort()
    const stop = new AbortController()
    this.signingIn.set(id, stop)
    this.onChange()
    try {
      this.secrets.remove(accountName(preset))
      await signInWithBrowser({ serverUrl: preset.hosted.url, scope: preset.hosted.scope, app: this.app, secrets: this.secrets, name: accountName(preset), open: this.open, signal: stop.signal })
    } catch (error) {
      this.secrets.remove(accountName(preset))
      throw error instanceof UserError ? error : new UserError(`Signing in to ${preset.name} did not work: ${clip((error as Error).message, 200)}`)
    } finally {
      if (this.signingIn.get(id) === stop) this.signingIn.delete(id)
      this.onChange()
    }
    this.addRow(id)
    await this.restart(preset)
    await this.start(preset).catch(() => { /* The card shows the problem. */ })
  }

  cancelSignIn(id: string): void {
    this.signingIn.get(id)?.abort()
  }

  /** Forgets the sign-in here. The user can also remove the connection in their account at the service. */
  async signOut(id: string): Promise<void> {
    const preset = this.preset(id)
    this.secrets.remove(accountName(preset))
    await this.restart(preset)
  }

  /** The key goes into the keychain. It is tried right away, and kept only when the connector starts with it. */
  async setKey(id: string, key: string): Promise<void> {
    const preset = this.preset(id)
    const value = key.trim()
    if (!value) throw new UserError('Paste your key first.')
    if (value.length > 500 || /\s/.test(value)) throw new UserError('That does not look like a key.')
    if (!this.secrets.available()) throw new UserError('This computer has no safe place for keys, so Ensemble does not keep any.')
    if (this.signedIn(preset)) throw new UserError(`You are signed in to ${preset.name} with your account. Sign out first to use a key.`)
    this.secrets.set(secretName(preset), value)
    this.addRow(id)
    await this.restart(preset)
    try {
      await this.start(preset)
    } catch {
      const problem = this.problems.get(preset.id) ?? `${preset.name} could not be started.`
      this.secrets.remove(secretName(preset))
      await this.restart(preset)
      throw new UserError(`${problem} The key was not kept.`)
    }
  }

  async removeKey(id: string): Promise<void> {
    const preset = this.preset(id)
    this.secrets.remove(secretName(preset))
    await this.restart(preset)
  }

  setAsk(id: string, ask: boolean): void {
    this.preset(id)
    this.db.prepare('INSERT INTO connectors (id, ask, created_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET ask = excluded.ask').run(id, ask ? 1 : 0, Date.now())
  }

  /** Every tool of every connector that is set up. A connector that does not start is left out. */
  async tools(): Promise<OfferedTool[]> {
    const lists = await Promise.all(this.presets.filter((p) => this.way(p)).map((p) => this.start(p).then((l) => l.tools, () => [])))
    return lists.flat()
  }

  /** What the approval card says, and whether the user wants to be asked. */
  async lookUp(name: string): Promise<{ tool: OfferedTool; preset: ConnectorPreset; ask: boolean }> {
    const preset = this.presets.find((p) => name.startsWith(`${p.id}_`))
    const live = preset ? await this.start(preset) : undefined
    const tool = live?.tools.find((t) => t.name === name)
    if (!preset || !live || !tool) throw new UserError('That tool is not available any more.')
    return { tool, preset, ask: this.row(preset.id)?.ask !== 0 }
  }

  /** The approval card's title: what the agent wants, in plain words. */
  async describe(name: string, args: Record<string, unknown>): Promise<string> {
    const { preset } = await this.lookUp(name)
    const live = await this.start(preset)
    const short = name.slice(preset.id.length + 1)
    return `${preset.name}: ${live.way === 'account' ? preset.hosted!.describe(short, preset.hosted!.prepare(short, args)) : preset.describe(short, args)}`
  }

  /** What one use will cost, where the service can say before. Never throws. */
  async estimate(name: string, args: Record<string, unknown>): Promise<string | null> {
    try {
      const { preset } = await this.lookUp(name)
      const live = await this.start(preset)
      if (live.way !== 'account') return null
      const short = name.slice(preset.id.length + 1)
      return await preset.hosted!.estimate(caller(live.client), short, preset.hosted!.prepare(short, args))
    } catch {
      return null
    }
  }

  /** Runs one tool. Files it returns are saved in `folder`, and the answer says where. */
  async call(name: string, args: Record<string, unknown>, folder: string): Promise<string> {
    const { preset } = await this.lookUp(name)
    const live = await this.start(preset)
    const short = name.slice(preset.id.length + 1)
    if (live.way === 'account') {
      const hosted = preset.hosted!
      const call = caller(live.client)
      const clean = hosted.prepare(short, Object.fromEntries(Object.entries(args).filter(([k]) => !hosted.hidden.includes(k))))
      if (!hosted.isPaid(short)) return JSON.stringify(await call(short, clean))
      const made = await hosted.run(call, short, clean)
      const saved: string[] = []
      for (const file of made.files) saved.push(await download(folder, file, hosted.fileHosts))
      return [...saved, made.text].filter(Boolean).join('\n')
    }
    const result = await live.client.callTool({ name: short, arguments: args }, { timeout: 10 * 60_000 })
    const parts: string[] = []
    for (const item of (result.content ?? []) as Content[]) {
      if (item.type === 'text') parts.push(item.text)
      const file = item.type === 'resource' ? item.resource : item.type === 'audio' || item.type === 'image' ? item : null
      const data = file && ('blob' in file ? file.blob : 'data' in file ? file.data : undefined)
      if (file && typeof data === 'string') parts.push(await save(folder, Buffer.from(data, 'base64'), ('uri' in file ? file.uri : undefined) ?? `${preset.id}${extensionOf(file.mimeType)}`))
      else if (file && 'text' in file && typeof file.text === 'string') parts.push(file.text)
    }
    const answer = parts.join('\n').trim() || 'Done.'
    if (result.isError) throw new UserError(answer)
    return answer
  }

  async close(): Promise<void> {
    for (const stop of this.signingIn.values()) stop.abort()
    const all = [...this.live.values()]
    this.live.clear()
    await Promise.all(all.map((l) => l.then((x) => x.client.close(), () => {})))
  }

  /** Runs the official installer of the program a connector needs. */
  installerOf(id: string): string | null {
    return this.preset(id).program.install ?? null
  }

  /** The account comes first; the key is the backup. */
  private way(p: ConnectorPreset): Way | null {
    if (this.signedIn(p)) return 'account'
    if (this.hasKey(p) && this.find(p.program.name)) return 'key'
    return null
  }

  private signedIn(p: ConnectorPreset): boolean {
    return !!p.hosted && !!this.app && this.secrets.available() && hasSignIn(this.secrets, accountName(p))
  }

  private hasKey(p: ConnectorPreset): boolean {
    return this.secrets.available() && this.secrets.get(secretName(p)) !== null
  }

  private start(preset: ConnectorPreset): Promise<Live> {
    let live = this.live.get(preset.id)
    if (!live) {
      live = this.connect(preset)
      this.live.set(preset.id, live)
      live.then((l) => {
        this.problems.delete(preset.id)
        this.ready.set(preset.id, l)
        this.onChange()
      }, (error: Error) => {
        this.live.delete(preset.id)
        this.problems.set(preset.id, `${preset.name} could not be started: ${clip(error.message, 300)}`)
        this.onChange()
      })
    }
    return live
  }

  private async connect(preset: ConnectorPreset): Promise<Live> {
    const way = this.way(preset)
    const client = new Client({ name: 'ensemble', version: '0.1.0' })
    const forget = () => {
      this.live.delete(preset.id)
      this.ready.delete(preset.id)
    }
    if (way === 'account') {
      const hosted = preset.hosted!
      // Only stored tokens are used here. When they no longer work, the user signs in again.
      const provider = new StoredSignIn(this.secrets, accountName(preset), this.app!, `http://127.0.0.1:${this.app!.ports[0]}/callback`, hosted.scope, null)
      const transport = new StreamableHTTPClientTransport(new URL(hosted.url), { authProvider: provider })
      transport.onclose = forget
      try {
        await client.connect(transport, { timeout: 60_000 })
      } catch (error) {
        if (!hasSignIn(this.secrets, accountName(preset))) throw new Error('the sign-in has ended. Sign in again.')
        throw error
      }
      const { tools } = await client.listTools()
      return {
        client, way,
        tools: tools.filter((t) => hosted.tools.includes(t.name)).map((t) => ({
          name: `${preset.id}_${t.name}`,
          description: `${preset.name}: ${t.description ?? t.name}`,
          inputSchema: narrow(t.inputSchema as Record<string, unknown>, hosted),
          paid: hosted.isPaid(t.name)
        }))
      }
    }
    const key = this.secrets.get(secretName(preset))
    const command = this.find(preset.program.name)
    if (way !== 'key' || !key || !command) throw new Error('Not set up')
    const transport = new StdioClientTransport({
      command, args: preset.args, stderr: 'ignore',
      env: { ...getDefaultEnvironment(), ...preset.env, [preset.keyName]: key }
    })
    transport.onclose = forget
    await client.connect(transport, { timeout: 120_000 })
    const { tools } = await client.listTools()
    return {
      client, way,
      tools: tools.filter((t) => preset.tools.includes(t.name)).map((t) => ({
        name: `${preset.id}_${t.name}`,
        description: `${preset.name}: ${t.description ?? t.name}`,
        inputSchema: t.inputSchema as Record<string, unknown>,
        paid: preset.isPaid({ name: t.name, description: t.description ?? '' })
      }))
    }
  }

  private async restart(preset: ConnectorPreset): Promise<void> {
    const old = this.live.get(preset.id)
    this.live.delete(preset.id)
    this.ready.delete(preset.id)
    this.problems.delete(preset.id)
    await old?.then((l) => l.client.close(), () => {})
    this.onChange()
  }

  private preset(id: string): ConnectorPreset {
    const preset = this.presets.find((p) => p.id === id)
    if (!preset) throw new UserError('Unknown connector.')
    return preset
  }

  private addRow(id: string): void {
    this.db.prepare('INSERT INTO connectors (id, ask, created_at) VALUES (?, 1, ?) ON CONFLICT (id) DO NOTHING').run(id, Date.now())
  }

  private row(id: string): Row | undefined {
    return this.db.prepare('SELECT id, ask FROM connectors WHERE id = ?').get(id) as unknown as Row | undefined
  }
}

/** Calls a tool, and reads its answer as JSON where it is. A tool error becomes an error. */
function caller(client: Client): CallTool {
  return async (tool, args) => {
    const result = await client.callTool({ name: tool, arguments: args }, { timeout: 5 * 60_000 })
    const text = ((result.content ?? []) as Content[]).filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n')
    if (result.isError) throw new UserError(clip(text || 'The tool failed.', 500))
    if (result.structuredContent) return result.structuredContent
    try { return JSON.parse(text) } catch { return text }
  }
}

/** The tool's arguments as agents see them: without the ones Ensemble sets, and with choices narrowed. */
function narrow(schema: Record<string, unknown>, hosted: HostedService): Record<string, unknown> {
  const properties = { ...(schema.properties as Record<string, Record<string, unknown>> | undefined) }
  for (const key of hosted.hidden) delete properties[key]
  for (const [key, allowed] of Object.entries(hosted.only)) {
    const prop = properties[key]
    if (prop && Array.isArray(prop.enum)) properties[key] = { ...prop, enum: (prop.enum as string[]).filter((v) => allowed.includes(v)) }
  }
  const required = Array.isArray(schema.required) ? (schema.required as string[]).filter((r) => !hosted.hidden.includes(r)) : undefined
  return { ...schema, properties, ...(required ? { required } : {}) }
}

/** Downloads a finished file from the service, only from its own hosts. */
async function download(folder: string, file: { url: string; fallback?: string; name: string }, hosts: string[]): Promise<string> {
  const allowed = (url: string) => {
    const u = new URL(url)
    return (u.protocol === 'https:' || u.hostname === '127.0.0.1') && hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))
  }
  for (const url of [file.url, file.fallback].filter((u): u is string => !!u && allowed(u))) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) })
      if (!response.ok) continue
      const size = Number(response.headers.get('content-length') ?? 0)
      if (size > MAX_FILE) return 'The file was too large to keep.'
      return await save(folder, Buffer.from(await response.arrayBuffer()), file.name)
    } catch { /* Try the other address. */ }
  }
  return `The file ${file.name} could not be downloaded. It is still in your ElevenLabs flows.`
}

type Content =
  | { type: 'text'; text: string }
  | { type: 'resource'; resource: { uri: string; mimeType?: string; blob?: string; text?: string } }
  | { type: 'audio' | 'image'; data: string; mimeType?: string }
  | { type: 'resource_link' }

const secretName = (preset: ConnectorPreset) => `connector:${preset.id}`
const accountName = (preset: ConnectorPreset) => `connector:${preset.id}:account`

/** A file from a tool. Its name is made safe, and nothing is overwritten. */
async function save(folder: string, data: Buffer, from: string): Promise<string> {
  if (data.length > MAX_FILE) return 'The file was too large to keep.'
  const raw = from.split(/[\\/:]/).pop() ?? ''
  const clean = raw.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(-80) || 'file'
  const ext = extname(clean)
  const stem = clean.slice(0, clean.length - ext.length) || 'file'
  const dir = join(folder, MEDIA)
  await mkdir(dir, { recursive: true })
  let name = clean
  for (let n = 2; existsSync(join(dir, name)); n++) name = `${stem}-${n}${ext}`
  await writeFile(join(dir, name), data)
  return `Saved ${MEDIA}/${name} (${Math.max(1, Math.round(data.length / 1024))} KB) in your folder.`
}

function extensionOf(mime?: string): string {
  return { 'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'image/png': '.png', 'image/jpeg': '.jpg', 'video/mp4': '.mp4' }[mime ?? ''] ?? '.bin'
}
