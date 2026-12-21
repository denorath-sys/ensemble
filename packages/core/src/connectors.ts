import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { UserError, type ConnectorView } from './types'

// Image, audio and video tools, added as MCP servers with the user's own key. They bill per use.
// The key is read from the OS keychain only to start the server; agents never see it.

/** Where keys are kept. The app keeps them in the OS keychain. */
export interface Secrets {
  /** False where no safe store is available. Then keys cannot be saved. */
  available(): boolean
  get(name: string): string | null
  set(name: string, value: string): void
  remove(name: string): void
}

export interface ConnectorPreset {
  id: string
  name: string
  about: string
  /** Shown wherever it can be used: what it costs, and that it is not the user's plan. */
  cost: string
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

export const ELEVENLABS: ConnectorPreset = {
  id: 'elevenlabs',
  name: 'ElevenLabs',
  about: 'Voices, sound effects and music for your project.',
  cost: 'ElevenLabs bills per use: every voice line, sound or song uses credits from your ElevenLabs account, unlike your AI plans.',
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

interface Live { client: Client; tools: OfferedTool[] }
interface Row { id: string; ask: number }

/** Folder for files that tools return. Inside the agent's own folder, so they become part of its work. */
export const MEDIA = 'media'
const MAX_FILE = 200 * 1024 * 1024

export class Connectors {
  private readonly db: DatabaseSync
  private readonly secrets: Secrets
  private readonly presets: ConnectorPreset[]
  private readonly find: (program: string) => string | null
  private readonly live = new Map<string, Promise<Live>>()
  private readonly problems = new Map<string, string>()
  /** Tools of the connectors that are running. */
  private readonly ready = new Map<string, OfferedTool[]>()
  private readonly onChange: () => void

  constructor(options: { db: DatabaseSync; secrets: Secrets; presets: ConnectorPreset[]; findProgram: (name: string) => string | null; onChange?: () => void }) {
    this.onChange = options.onChange ?? (() => {})
    this.db = options.db
    this.secrets = options.secrets
    this.presets = options.presets
    this.find = options.findProgram
  }

  /** Does not wait for a connector to start: the list is sent again once it has. */
  list(): ConnectorView[] {
    return this.presets.map((p) => {
      const hasKey = this.secrets.available() && this.secrets.get(secretName(p)) !== null
      const program = this.find(p.program.name) !== null
      if (hasKey && program && !this.problems.has(p.id)) void this.start(p).catch(() => {})
      const tools = this.ready.get(p.id) ?? []
      return {
        id: p.id, name: p.name, about: p.about, cost: p.cost, keyUrl: p.keyUrl,
        program: program ? null : { name: p.program.name === 'uvx' ? 'uv' : p.program.name, url: p.program.url, canInstall: !!p.program.install },
        canSaveKeys: this.secrets.available(),
        hasKey, ask: this.row(p.id)?.ask !== 0,
        tools: tools.map((t) => ({ name: t.name, paid: t.paid })),
        starting: hasKey && program && this.live.has(p.id) && !this.ready.has(p.id),
        problem: this.problems.get(p.id) ?? null
      }
    })
  }

  /** The key goes into the keychain. It is tried right away, and kept only when the connector starts with it. */
  async setKey(id: string, key: string): Promise<void> {
    const preset = this.preset(id)
    const value = key.trim()
    if (!value) throw new UserError('Paste your key first.')
    if (value.length > 500 || /\s/.test(value)) throw new UserError('That does not look like a key.')
    if (!this.secrets.available()) throw new UserError('This computer has no safe place for keys, so Ensemble does not keep any.')
    this.secrets.set(secretName(preset), value)
    this.db.prepare('INSERT INTO connectors (id, ask, created_at) VALUES (?, 1, ?) ON CONFLICT (id) DO NOTHING').run(id, Date.now())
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

  /** Every tool of every connector with a key. A connector that does not start is left out. */
  async tools(): Promise<OfferedTool[]> {
    const ready = this.presets.filter((p) => this.secrets.available() && this.secrets.get(secretName(p)) !== null && this.find(p.program.name))
    const lists = await Promise.all(ready.map((p) => this.start(p).then((l) => l.tools, () => [])))
    return lists.flat()
  }

  /** What the approval card says, and whether the user wants to be asked. */
  async lookUp(name: string): Promise<{ tool: OfferedTool; preset: ConnectorPreset; ask: boolean }> {
    const preset = this.presets.find((p) => name.startsWith(`${p.id}_`))
    const tool = preset ? (await this.start(preset)).tools.find((t) => t.name === name) : undefined
    if (!preset || !tool) throw new UserError('That tool is not available any more.')
    return { tool, preset, ask: this.row(preset.id)?.ask !== 0 }
  }

  /** Runs one tool. Files it returns are saved in `folder`, and the answer says where. */
  async call(name: string, args: Record<string, unknown>, folder: string): Promise<string> {
    const { preset } = await this.lookUp(name)
    const { client } = await this.start(preset)
    const result = await client.callTool({ name: name.slice(preset.id.length + 1), arguments: args }, { timeout: 10 * 60_000 })
    const parts: string[] = []
    for (const item of (result.content ?? []) as Content[]) {
      if (item.type === 'text') parts.push(item.text)
      const file = item.type === 'resource' ? item.resource : item.type === 'audio' || item.type === 'image' ? item : null
      const data = file && ('blob' in file ? file.blob : 'data' in file ? file.data : undefined)
      if (file && typeof data === 'string') parts.push(await save(folder, data, ('uri' in file ? file.uri : undefined) ?? `${preset.id}${extensionOf(file.mimeType)}`))
      else if (file && 'text' in file && typeof file.text === 'string') parts.push(file.text)
    }
    const answer = parts.join('\n').trim() || 'Done.'
    if (result.isError) throw new UserError(answer)
    return answer
  }

  async close(): Promise<void> {
    const all = [...this.live.values()]
    this.live.clear()
    await Promise.all(all.map((l) => l.then((x) => x.client.close(), () => {})))
  }

  private start(preset: ConnectorPreset): Promise<Live> {
    let live = this.live.get(preset.id)
    if (!live) {
      live = this.connect(preset)
      this.live.set(preset.id, live)
      live.then((l) => {
        this.problems.delete(preset.id)
        this.ready.set(preset.id, l.tools)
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
    const key = this.secrets.get(secretName(preset))
    const command = this.find(preset.program.name)
    if (!key || !command) throw new Error('Not set up')
    const transport = new StdioClientTransport({
      command, args: preset.args, stderr: 'ignore',
      env: { ...getDefaultEnvironment(), ...preset.env, [preset.keyName]: key }
    })
    const client = new Client({ name: 'ensemble', version: '0.1.0' })
    transport.onclose = () => {
      this.live.delete(preset.id)
      this.ready.delete(preset.id)
    }
    await client.connect(transport, { timeout: 120_000 })
    const { tools } = await client.listTools()
    return {
      client,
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
  }

  /** Runs the official installer of the program a connector needs. */
  installerOf(id: string): string | null {
    return this.preset(id).program.install ?? null
  }

  private preset(id: string): ConnectorPreset {
    const preset = this.presets.find((p) => p.id === id)
    if (!preset) throw new UserError('Unknown connector.')
    return preset
  }

  private row(id: string): Row | undefined {
    return this.db.prepare('SELECT id, ask FROM connectors WHERE id = ?').get(id) as unknown as Row | undefined
  }
}

type Content =
  | { type: 'text'; text: string }
  | { type: 'resource'; resource: { uri: string; mimeType?: string; blob?: string; text?: string } }
  | { type: 'audio' | 'image'; data: string; mimeType?: string }
  | { type: 'resource_link' }

const secretName = (preset: ConnectorPreset) => `connector:${preset.id}`

/** A file from a tool. Its name is made safe, and nothing is overwritten. */
async function save(folder: string, base64: string, from: string): Promise<string> {
  const data = Buffer.from(base64, 'base64')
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
