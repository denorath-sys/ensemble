import { totalmem } from 'node:os'
import { AcpAdapter, OPENCODE, type Preset } from './acp'
import { Cli } from './cli'
import { list, number, object, text, type Json } from './json'
import type { AgentAdapter, AgentEvent, AgentRun, Need, SetupStatus, SignIn, StartOptions } from './types'

// Models that run on this computer, in LM Studio or Ollama. OpenCode does the agent's part:
// it reads and changes files and uses the team's tools, with the local model as its only model.
// LM Studio: https://lmstudio.ai/docs/developer/rest - Ollama: https://docs.ollama.com/api

export interface LocalModel {
  /** The app and the model's own name in it, such as "lmstudio/qwen/qwen3-8b". */
  id: string
  app: 'lmstudio' | 'ollama'
  key: string
  name: string
  /** It can use tools, which work in a project needs. */
  tools: boolean
  /** It understands pictures. */
  sees: boolean
  size: number
  maxContext: number | null
  /** Opened in LM Studio now, with this much room. */
  open: { id: string; context: number }[]
}

export interface LocalPlaces {
  lmStudio: string
  ollama: string
}

const DEFAULT_PLACES: LocalPlaces = { lmStudio: 'http://127.0.0.1:1234', ollama: 'http://127.0.0.1:11434' }
const APP_NAMES = { lmstudio: 'LM Studio', ollama: 'Ollama' }

/** How much a model can keep in mind, in tokens. More takes more memory. */
const CONTEXT = 32_768
/** OpenCode's own instructions and tools take a good part of this. With less, a model forgets its task. */
const MIN_CONTEXT = 16_384
/** A model Ensemble opened is closed again after this long without work, to free the memory. */
const IDLE_MS = 10 * 60_000

const PROVIDER = 'ensemble-local'

export class LocalAdapter implements AgentAdapter {
  readonly id = 'local'
  readonly name = 'Local model'
  readonly note = 'Runs on this computer with LM Studio or Ollama. It needs no account and no plan, and your project is not sent to a model provider.'
  private readonly places: () => LocalPlaces
  private readonly binary: string | undefined
  private readonly openCode: Cli
  private readonly lms: Cli
  private chosen: string | null = null
  private working = 0
  private idle: NodeJS.Timeout | null = null
  /** What Ensemble opened in LM Studio, and so may close. */
  private readonly opened = new Set<string>()
  private turn: Promise<unknown> = Promise.resolve()

  constructor(options: { binary?: string | undefined; lms?: string | undefined; places?: () => LocalPlaces } = {}) {
    this.binary = options.binary
    this.openCode = new Cli(OPENCODE.cli, options.binary)
    this.lms = new Cli({ command: 'lms', install: '', dirs: ['.lmstudio/bin'] }, options.lms)
    this.places = options.places ?? (() => DEFAULT_PLACES)
  }

  async status(): Promise<SetupStatus> {
    const [version, found] = await Promise.all([this.openCode.version(), findLocalModels(this.places())])
    const model = pickModel(found.models, this.chosen)
    const need = this.need(found, version !== null)
    return {
      installed: version !== null,
      version,
      signedIn: need === null,
      billing: need ? null : 'local',
      need,
      models: found.models.map((m) => ({ id: m.id, name: `${m.name} (${APP_NAMES[m.app]})${m.tools ? '' : ', only talks'}` })),
      model: model?.id ?? null
    }
  }

  /** The next thing the user has to do, one at a time. */
  private need({ models, running }: Found, hasOpenCode: boolean): Need | null {
    if (models.length === 0) {
      if (running.length > 0) {
        const where = running.map((app) => APP_NAMES[app]).join(' and ')
        return { text: `${where} has no model on this computer yet. Download one there, then check again. Choose one that can use tools, so it can work in projects.`, action: null, link: null }
      }
      if (this.lms.find()) return { text: 'LM Studio is on this computer, but its server is off. Only programs on this computer can reach it.', action: 'connect', label: 'Turn on LM Studio’s server', link: null }
      return { text: 'Install LM Studio, open it and download a model there. Ollama works too.', action: null, link: 'https://lmstudio.ai/download' }
    }
    if (!hasOpenCode) return { text: 'One part is missing: OpenCode, the free program that lets a local model read and change files. Ensemble runs its official installer.', action: 'install', label: 'Install OpenCode', link: null }
    return null
  }

  install(): Promise<void> { return this.openCode.install() }

  async signIn(): Promise<SignIn> { throw new Error('A local model needs no account') }

  /** Turns on LM Studio's own server, which only listens to this computer. */
  async connect(): Promise<void> {
    const result = await this.lms.capture(['server', 'start', '--bind', '127.0.0.1'])
    if (result?.code !== 0) throw new Error(`LM Studio's server did not start (${result?.code}): ${result?.stderr.slice(-300)}`)
  }

  chooseModel(id: string | null): void { this.chosen = id }

  async start(options: StartOptions): Promise<AgentRun> {
    return new LocalRun(() => this.prepare(options), () => this.release())
  }

  /** Closes what Ensemble opened, so the memory is free again. */
  async close(): Promise<void> {
    if (this.idle) clearTimeout(this.idle)
    const { lmStudio } = this.places()
    const ids = [...this.opened]
    this.opened.clear()
    await Promise.all(ids.map((id) => ask(`${lmStudio}/api/v1/models/unload`, { instance_id: id }, 5000).catch(() => null)))
  }

  private async prepare(options: StartOptions): Promise<AgentRun> {
    this.working++
    if (this.idle) clearTimeout(this.idle)
    const places = this.places()
    // One after the other, or two agents starting together would open the model twice.
    const ready = this.turn.then(async () => {
      const model = pickModel((await findLocalModels(places)).models, this.chosen)
      if (!model) throw new LocalError('No local model was found. Look at Local model on the Agents page.')
      if (!model.tools && !options.readOnly) throw new LocalError(`${model.name} cannot use tools, so it can only talk. Choose another model on the Agents page.`)
      return { model, ...(model.app === 'lmstudio' ? await this.openInLmStudio(model, places) : await openInOllama(model, places)) }
    })
    this.turn = ready.catch(() => {})
    const { model, id, context } = await ready
    const base = model.app === 'lmstudio' ? places.lmStudio : places.ollama
    return new AcpAdapter(localPreset(model, id, context, `${base}/v1`), this.binary).start(options)
  }

  private release(): void {
    if (--this.working > 0 || this.opened.size === 0) return
    this.idle = setTimeout(() => { void this.close() }, IDLE_MS)
    this.idle.unref()
  }

  private async openInLmStudio(model: LocalModel, { lmStudio }: LocalPlaces): Promise<{ id: string; context: number }> {
    const roomy = model.open.find((o) => o.context >= MIN_CONTEXT)
    if (roomy) return roomy
    // Opening it a second time would take the memory twice, and closing it is up to the user.
    if (model.open.length > 0) throw new LocalError(`${model.name} is open in LM Studio with too little room (context length ${model.open[0]!.context}). Eject it there and try again: Ensemble then opens it with enough.`)
    const wanted = Math.min(CONTEXT, model.maxContext ?? CONTEXT)
    if (wanted < MIN_CONTEXT) throw tooSmall(model)
    const loaded = await ask(`${lmStudio}/api/v1/models/load`, { model: model.key, context_length: wanted }, 300_000)
      .catch((error: Error) => { throw new LocalError(`LM Studio could not open ${model.name}. It may need more memory than is free. (${error.message})`) })
    const id = text(loaded.instance_id) ?? model.key
    this.opened.add(id)
    return { id, context: wanted }
  }
}

/** Ollama decides itself how much room a model gets, so Ensemble can only look. Too little is cut off silently. */
async function openInOllama(model: LocalModel, { ollama }: LocalPlaces): Promise<{ id: string; context: number }> {
  if (model.maxContext !== null && model.maxContext < MIN_CONTEXT) throw tooSmall(model)
  await ask(`${ollama}/api/generate`, { model: model.key, stream: false }, 300_000)
    .catch((error: Error) => { throw new LocalError(`Ollama could not open ${model.name}. It may need more memory than is free. (${error.message})`) })
  const running = list((await ask(`${ollama}/api/ps`)).models).find((m) => m.name === model.key || m.model === model.key)
  const context = number(running?.context_length)
  if (context !== null && context < MIN_CONTEXT) {
    throw new LocalError(`Ollama gives its models too little room (context length ${context}). Open Ollama’s settings, set the context length to 32k or more, and try again.`)
  }
  return { id: model.key, context: context ?? CONTEXT }
}

const tooSmall = (model: LocalModel) => new LocalError(`${model.name} can keep too little in mind for this work. Choose another model on the Agents page.`)

/** A problem whose message is written for the user. */
class LocalError extends Error {}

/** OpenCode with one model: nothing else can be reached, also not by its helpers for titles and summaries. */
export function localPreset(model: LocalModel, modelId: string, context: number, baseURL: string): Preset {
  const wanted = `${PROVIDER}/${model.key}`
  return {
    ...OPENCODE,
    id: 'local',
    name: 'Local model',
    env: {
      ...OPENCODE.env,
      OPENCODE_DISABLE_FREE_MODELS: '1',
      // Its public list of models is not needed. Without it, OpenCode 2.6.7 made no connection outside this computer.
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        permission: { bash: 'ask', external_directory: 'ask' },
        model: wanted,
        share: 'disabled',
        policies: [
          { action: 'provider.use', resource: '*', effect: 'deny' },
          { action: 'provider.use', resource: PROVIDER, effect: 'allow' },
          { action: 'websearch.use', resource: '*', effect: 'deny' }
        ],
        providers: {
          [PROVIDER]: {
            name: 'Local model',
            package: '@opencode/ai/providers/openai-compatible',
            // Reading a long text takes a small computer minutes before the first word comes.
            settings: { baseURL, apiKey: 'none', headerTimeout: 1_800_000, chunkTimeout: 1_800_000 },
            models: {
              [model.key]: {
                modelID: modelId,
                name: model.name,
                capabilities: { tools: model.tools, input: model.sees ? ['text', 'image'] : ['text'], output: ['text'] },
                limit: { context, output: Math.min(8192, Math.floor(context / 4)) }
              }
            }
          }
        }
      })
    },
    chooseModel: (offered) => offered.find((m) => m === wanted) ?? null
  }
}

interface Found { models: LocalModel[]; running: LocalModel['app'][] }

/** Looks in both apps. One that is not running is simply not there. */
export async function findLocalModels({ lmStudio, ollama }: LocalPlaces): Promise<Found> {
  const [studio, other] = await Promise.all([
    ask(`${lmStudio}/api/v1/models`).then((r) => readLmStudio(r), () => null),
    ask(`${ollama}/api/tags`).then((r) => readOllama(r, (model) => ask(`${ollama}/api/show`, { model })), () => null)
  ])
  return {
    models: [...(studio ?? []), ...(other ?? [])],
    running: [...(studio ? ['lmstudio' as const] : []), ...(other ? ['ollama' as const] : [])]
  }
}

export function readLmStudio(reply: Json): LocalModel[] {
  return list(reply.models).flatMap((m) => {
    const key = text(m.key)
    if (m.type !== 'llm' || !key) return []
    return [{
      id: `lmstudio/${key}`, app: 'lmstudio' as const, key, name: text(m.display_name) ?? key,
      tools: object(m.capabilities).trained_for_tool_use === true, sees: object(m.capabilities).vision === true,
      size: number(m.size_bytes) ?? 0, maxContext: number(m.max_context_length),
      open: list(m.loaded_instances).map((i) => ({ id: String(i.id), context: number(object(i.config).context_length) ?? 0 }))
    }]
  })
}

/** Ollama also lists models that run in its cloud. Those are not on this computer, so they are left out. */
export async function readOllama(reply: Json, show: (model: string) => Promise<Json>): Promise<LocalModel[]> {
  const here = list(reply.models).filter((m) => text(m.name) && !m.remote_host && !m.remote_model && !/[:-]cloud$/.test(String(m.name)))
  const found = await Promise.all(here.map(async (m) => {
    const key = String(m.name)
    const details = await show(key).catch(() => null)
    if (!details || details.remote_host || details.remote_model) return []
    const can = Array.isArray(details.capabilities) ? details.capabilities : []
    if (!can.includes('completion')) return []
    const info = object(details.model_info)
    const room = Object.keys(info).find((k) => k.endsWith('.context_length'))
    return [{
      id: `ollama/${key}`, app: 'ollama' as const, key, name: key, tools: can.includes('tools'), sees: can.includes('vision'),
      size: number(m.size) ?? 0, maxContext: room ? number(info[room]) : null, open: []
    }]
  }))
  return found.flat()
}

/** The user's choice. Otherwise one that is open already, or the largest that fits well in memory. */
export function pickModel(models: LocalModel[], chosen: string | null, memory = totalmem()): LocalModel | null {
  const own = models.find((m) => m.id === chosen)
  if (own) return own
  const able = models.some((m) => m.tools) ? models.filter((m) => m.tools) : models
  const bySize = [...able].sort((a, b) => b.size - a.size)
  return able.find((m) => m.open.length > 0) ?? bySize.find((m) => m.size < memory * 0.5) ?? bySize.at(-1) ?? null
}

async function ask(url: string, body?: object, timeoutMs = 3000): Promise<Json> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
  })
  if (!response.ok) throw new Error(`answered ${response.status}`)
  return object(await response.json())
}

/** Opening a model can take a minute. The run exists from the start, so it can be stopped meanwhile. */
class LocalRun implements AgentRun {
  private readonly ready: Promise<AgentRun>
  private readonly release: () => void
  private inner: AgentRun | null = null
  private state: 'running' | 'finished' = 'running'
  private stopped = false
  private stopWaiting: () => void = () => {}
  private readonly halted: Promise<null>

  constructor(prepare: () => Promise<AgentRun>, release: () => void) {
    this.release = release
    this.halted = new Promise((resolve) => { this.stopWaiting = () => resolve(null) })
    this.ready = prepare()
    this.ready.then((run) => { this.inner = run; if (this.stopped) run.stop() }, () => {})
  }

  async *stream(): AsyncIterable<AgentEvent> {
    try {
      const run = await Promise.race([this.ready, this.halted])
      if (!run) { yield finished('stopped', 'Stopped.'); return }
      yield* run.stream()
    } catch (error) {
      if (!(error instanceof LocalError)) console.error('Local model failed', error)
      yield finished('failed', error instanceof LocalError ? error.message : 'The local model could not be started.')
    } finally {
      this.state = 'finished'
      this.release()
    }
  }

  async send(message: string): Promise<boolean> {
    if (this.stopped || this.state === 'finished') return false
    const run = await Promise.race([this.ready, this.halted]).catch(() => null)
    return run ? run.send(message) : false
  }

  stop(): void {
    this.stopped = true
    if (this.inner) this.inner.stop()
    else this.stopWaiting()
  }

  status(): 'running' | 'finished' { return this.state }
}

const finished = (outcome: 'failed' | 'stopped', message: string): AgentEvent =>
  ({ type: 'finished', outcome, message, inputTokens: null, outputTokens: null })
