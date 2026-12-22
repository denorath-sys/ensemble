import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalAdapter, type AgentEvent, type AgentRun } from '../src'
import { findLocalModels, localPreset, pickModel, type LocalModel } from '../src/local'
// @ts-expect-error Plain JavaScript, also used by the app tests.
import { QWEN, startLmStudio, startOllama } from './fake-local.mjs'

const NOBODY = 'http://127.0.0.1:9'
const program = (name: string) => fileURLToPath(new URL(`./fake-${name}.mjs`, import.meta.url))
let work: string
const servers: { close(): void }[] = []
interface Stand { url: string; calls: { path: string; body: unknown }[]; close(): void }
const start = async (server: Promise<Stand>): Promise<Stand> => { const s = await server; servers.push(s); return s }
const adapterFor = (places: { lmStudio?: string; ollama?: string }) => new LocalAdapter({
  binary: program('opencode'), lms: program('lms'), places: () => ({ lmStudio: NOBODY, ollama: NOBODY, ...places })
})
const options = (prompt: string) => ({ workdir: work, prompt, instructions: 'You are the Writer.', protectedPaths: [join(work, '.git')] })
async function collect(run: AgentRun): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const e of run.stream()) if (e.type !== 'typing') events.push(e)
  return events
}

beforeEach(() => {
  work = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-local-'))), 'work')
  mkdirSync(work)
})
afterEach(() => {
  for (const s of servers.splice(0)) s.close()
  delete process.env.FAKE_LM_STUDIO
  rmSync(join(work, '..'), { recursive: true, force: true, maxRetries: 10 })
})

describe('Local models', () => {
  it('turns on LM Studio’s server, works with a model there, and frees the memory again', async () => {
    const studio = await start(startLmStudio({ on: false }))
    process.env.FAKE_LM_STUDIO = studio.url
    const adapter = adapterFor({ lmStudio: studio.url })
    expect(await adapter.status()).toMatchObject({ signedIn: false, need: { action: 'connect' } })
    await adapter.connect()
    expect(await adapter.status()).toMatchObject({
      installed: true, signedIn: true, billing: 'local', need: null, model: 'lmstudio/qwen/qwen3-8b',
      models: [{ name: 'Qwen3 8B (LM Studio)' }, { name: 'Tiny Talker (LM Studio), only talks' }]
    })
    // Two at once open the model only once.
    const runs = await Promise.all([collect(await adapter.start(options('Make it'))), collect(await adapter.start(options('TALK hi')))])
    expect(runs[0]).toMatchObject([
      { type: 'started', model: 'ensemble-local/qwen/qwen3-8b' }, { type: 'text' },
      { type: 'tool', summary: 'Changing local.txt' }, { type: 'tool_result', ok: true }, { type: 'text' }, { outcome: 'ok' }
    ])
    expect(runs[1]!.at(-1)).toMatchObject({ outcome: 'ok' })
    expect(studio.calls.filter((c) => c.path === '/api/v1/models/load').map((c) => c.body)).toEqual([{ model: 'qwen/qwen3-8b', context_length: 32768 }])
    await adapter.close()
    expect(studio.calls.at(-1)).toEqual({ path: '/api/v1/models/unload', body: { instance_id: 'qwen/qwen3-8b' } })
  })

  it('leaves alone what the user opened, and says when it has too little room', async () => {
    const opened = (context: number) => ({ ...QWEN, loaded_instances: [{ id: 'mine', config: { context_length: context } }] })
    const roomy = await start(startLmStudio({ models: [opened(20000)] }))
    const adapter = adapterFor({ lmStudio: roomy.url })
    expect((await collect(await adapter.start(options('Make it')))).at(-1)).toMatchObject({ outcome: 'ok' })
    await adapter.close()
    expect(roomy.calls.filter((c) => /load$/.test(c.path))).toEqual([])

    const tight = await start(startLmStudio({ models: [opened(4096)] }))
    expect(await collect(await adapterFor({ lmStudio: tight.url }).start(options('Make it')))).toMatchObject([
      { type: 'finished', outcome: 'failed', message: expect.stringMatching(/context length 4096.*Eject it/) }
    ])
  })

  it('lets a model without tools talk, but not work', async () => {
    const studio = await start(startLmStudio())
    const adapter = adapterFor({ lmStudio: studio.url })
    adapter.chooseModel('lmstudio/tiny/talker')
    expect((await collect(await adapter.start(options('Make it')))).at(-1)).toMatchObject({ outcome: 'failed', message: expect.stringContaining('can only talk') })
    expect((await collect(await adapter.start({ ...options('TALK hello'), readOnly: true }))).at(-1)).toMatchObject({ outcome: 'ok', message: expect.stringContaining('tiny/talker says: hello') })
  })

  it('can be stopped while the model is still opening', async () => {
    const studio = await start(startLmStudio({ loadMs: 1000 }))
    const run = await adapterFor({ lmStudio: studio.url }).start(options('Make it'))
    await vi.waitFor(() => expect(studio.calls.some((c) => /load$/.test(c.path))).toBe(true))
    run.stop()
    expect(await collect(run)).toMatchObject([{ type: 'finished', outcome: 'stopped' }])
    expect(await run.send('late')).toBe(false)
  })

  it('uses Ollama, without the models that run in its cloud', async () => {
    const ollama = await start(startOllama())
    expect((await findLocalModels({ lmStudio: NOBODY, ollama: ollama.url })).models).toMatchObject([{ id: 'ollama/gemma4:latest', tools: true, maxContext: 131072 }])
    expect((await collect(await adapterFor({ ollama: ollama.url }).start(options('Make it'))))[0]).toMatchObject({ model: 'ensemble-local/gemma4:latest' })
    const tight = await start(startOllama({ context: 4096 }))
    expect((await collect(await adapterFor({ ollama: tight.url }).start(options('Make it')))).at(-1)).toMatchObject({ outcome: 'failed', message: expect.stringContaining('set the context length to 32k') })
  })

  it('says what is missing, one step at a time', async () => {
    const empty = await start(startLmStudio({ models: [] }))
    expect((await adapterFor({ lmStudio: empty.url }).status()).need).toMatchObject({ action: null, text: expect.stringContaining('no model') })
    expect((await adapterFor({}).status()).need).toMatchObject({ action: 'connect' })
  })

  it('allows OpenCode nothing but the local model', () => {
    const model: LocalModel = { id: 'ollama/m', app: 'ollama', key: 'm', name: 'M', tools: true, sees: false, size: 1, maxContext: null, open: [] }
    const preset = localPreset(model, 'm', 32768, 'http://127.0.0.1:11434/v1')
    const config = JSON.parse(preset.env!.OPENCODE_CONFIG_CONTENT!)
    expect(config.policies.slice(0, 2)).toEqual([
      { action: 'provider.use', resource: '*', effect: 'deny' }, { action: 'provider.use', resource: 'ensemble-local', effect: 'allow' }
    ])
    expect(preset.env).toMatchObject({ OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_FREE_MODELS: '1' })
    expect(preset.chooseModel!(['opencode/deepseek-v9-free', 'openai/gpt'])).toBeNull()
  })

  it('picks the open model, else the largest that fits in memory', () => {
    const m = (id: string, size: number, more: Partial<LocalModel> = {}): LocalModel => ({ id, app: 'lmstudio', key: id, name: id, tools: true, sees: false, size, maxContext: null, open: [], ...more })
    const all = [m('small', 2), m('medium', 7), m('large', 30), m('talker', 6, { tools: false })]
    expect(pickModel(all, null, 16)?.id).toBe('medium')
    expect(pickModel(all, 'large', 16)?.id).toBe('large')
    expect(pickModel(all, 'gone', 1)?.id).toBe('small')
    expect(pickModel([...all, m('open', 1, { open: [{ id: 'x', context: 1 }] })], null, 16)?.id).toBe('open')
    expect(pickModel([], null)).toBeNull()
  })
})
