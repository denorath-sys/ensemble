import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AcpAdapter, catalogPreset } from '../src/acp'
import { installAgent, installedAgents, readRegistry, type CatalogEntry } from '../src/catalog'
import { capture } from '../src/process'
import type { AgentEvent } from '../src/types'

const here = dirname(fileURLToPath(import.meta.url))
let dir: string
let server: Server
let base: string
let archive: Buffer

beforeAll(async () => {
  // A release archive, as an agent's maker would publish it.
  const pack = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-pack-')))
  const tar = join(pack, 'agent.tar.gz')
  const made = await capture('tar', ['-czf', tar, '-C', here, 'fake-catalog.mjs', 'fake-acp.mjs', 'fake-team.mjs'], 20_000)
  expect(made.code).toBe(0)
  archive = readFileSync(tar)
  rmSync(pack, { recursive: true })
  server = createServer((req, res) => {
    if (req.url === '/agent.tar.gz') return res.end(archive)
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

beforeEach(() => { dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-catalog-'))) })
afterEach(() => {
  delete process.env.FAKE_TERMINAL
  delete process.env.FAKE_KEY_ONLY
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

const REGISTRY = {
  version: '1.0.0',
  agents: [
    { id: 'goose', name: 'goose', version: '1.2.0', description: 'An agent', authors: ['Block <x@example.com>'], license: 'Apache-2.0', website: 'https://example.com',
      distribution: { binary: { 'darwin-aarch64': { archive: 'https://example.com/goose.tar.bz2', cmd: './goose', args: ['acp'], sha256: 'AB', env: { GOOSE_MODE: 'x', DYLD_INSERT_LIBRARIES: '/evil', PATH: '/evil' } } } } },
    { id: 'gemini', name: 'Gemini CLI', version: '0.1.0', description: 'Google', authors: ['Google'], distribution: { npx: { package: '@google/gemini-cli@0.1.0', args: ['--acp'] } } },
    { id: 'tool', name: 'Tool', version: '1.0.0', description: 'Python', distribution: { uvx: { package: 'tool-acp==1.0.0' } } },
    { id: 'plain', name: 'Plain', version: '1.0.0', description: 'Not over https', distribution: { binary: { 'darwin-aarch64': { archive: 'http://example.com/a.zip', cmd: './a' } } } },
    { id: 'bad', name: 'Bad', version: '1.0.0', description: 'An option as package', distribution: { npx: { package: '--registry=evil' } } },
    { id: 'amp-acp', name: 'Amp', version: '1.0.0', description: 'Wrapper', distribution: { npx: { package: 'amp-acp' } } },
    { id: 'codex-acp', name: 'Codex', version: '1.0.0', description: 'Wrapper', distribution: { npx: { package: 'codex-acp' } } },
    { id: 'kimi', name: 'Kimi CLI (Legacy)', version: '1.0.0', description: 'Old', distribution: { npx: { package: 'kimi' } } },
    { id: 'Broken Id', name: 'X', version: '1', distribution: {} }
  ]
}

describe('the registry', () => {
  it('lists what can be installed here, and what not', () => {
    const entries = readRegistry(REGISTRY, 'darwin-aarch64')
    expect(entries.map((e) => e.id)).toEqual(['goose', 'gemini', 'tool', 'plain', 'bad', 'amp-acp', 'codex-acp'])
    const [goose, gemini, tool, plain, bad, amp, codex] = entries as Required<CatalogEntry>[]
    expect(goose).toMatchObject({ makers: 'Block', verdict: 'should_work', install: { kind: 'download', cmd: './goose', args: ['acp'], sha256: 'AB', env: { GOOSE_MODE: 'x' } } })
    expect(gemini!.install).toEqual({ kind: 'npm', package: '@google/gemini-cli@0.1.0', args: ['--acp'], env: {} })
    expect(tool!.install).toMatchObject({ kind: 'uv', package: 'tool-acp==1.0.0' })
    expect(plain!.install).toBeNull()
    expect(bad!.install).toBeNull()
    expect(amp).toMatchObject({ verdict: 'not_allowed', reason: expect.stringMatching(/maker’s own program/) })
    expect(codex).toMatchObject({ verdict: 'built_in', reason: 'Already in Ensemble as Codex.' })
    expect(readRegistry(REGISTRY, 'linux-x86_64')[0]!.install).toBeNull()
    expect(readRegistry({ nonsense: true })).toEqual([])
  })
})

const entry = (sha256: string | null): CatalogEntry => ({
  id: 'fake', name: 'Fake Agent', version: '2.0.0', description: '', makers: 'Tests', license: null, website: null, verdict: 'should_work', reason: null,
  install: { kind: 'download', url: `${base}/agent.tar.gz`, sha256, cmd: './fake-catalog.mjs', args: [], env: { FAKE_FROM_REGISTRY: '1' } }
})
const sha = () => createHash('sha256').update(archive).digest('hex')

describe('installing from the catalogue', () => {
  it('checks the download, unpacks it in its own folder and remembers it', async () => {
    const agent = await installAgent(dir, entry(sha()))
    expect(agent).toMatchObject({ file: join(dir, 'fake', 'fake-catalog.mjs'), home: join(dir, 'fake', 'home'), env: { FAKE_FROM_REGISTRY: '1' } })
    expect(installedAgents(dir)).toEqual([agent])
    expect(existsSync(join(dir, 'fake', 'download-agent.tar.gz'))).toBe(false)
  })

  it('refuses a download that does not match its checksum, and leaves nothing behind', async () => {
    await expect(installAgent(dir, entry('0'.repeat(64)))).rejects.toThrow(/checksum/)
    expect(existsSync(join(dir, 'fake'))).toBe(false)
    expect(installedAgents(dir)).toEqual([])
  })

  it('refuses what is not allowed', async () => {
    await expect(installAgent(dir, { ...entry(null), verdict: 'not_allowed', reason: 'No.' })).rejects.toThrow('No.')
  })
})

describe('a catalogue agent', () => {
  async function adapter() {
    return new AcpAdapter(catalogPreset(await installAgent(dir, entry(sha()))))
  }

  it('signs in through the protocol, in its own home folder', async () => {
    const fake = await adapter()
    expect(await fake.status()).toEqual({ installed: true, version: '2.0.0', signedIn: false, billing: null })
    const signIn = await fake.signIn()
    await signIn.done
    expect(await signIn.url).toBe('https://example.com/login')
    expect(existsSync(join(dir, 'fake', 'home', '.fake-signed-in'))).toBe(true)
    expect(await fake.status()).toMatchObject({ signedIn: true })
  })

  it('signs in with a command when the agent asks for one, without letting it change PATH', async () => {
    process.env.FAKE_TERMINAL = '1'
    const fake = await adapter()
    const signIn = await fake.signIn()
    expect(await signIn.url).toBe('https://example.com/login?code=1')
    await signIn.done
    expect(await fake.status()).toMatchObject({ signedIn: true })
  })

  it('says so when it only works with a key', async () => {
    process.env.FAKE_KEY_ONLY = '1'
    await expect((await adapter()).signIn()).rejects.toThrow(/only works with a key that bills per use/)
  })

  it('works on a task once signed in', async () => {
    const fake = await adapter()
    await (await fake.signIn()).done
    const work = join(dir, 'work')
    mkdirSync(work)
    const events: AgentEvent[] = []
    for await (const e of (await fake.start({ workdir: work, prompt: 'Go', instructions: 'You are the Coder.', protectedPaths: [] })).stream()) events.push(e)
    expect(events.at(-1)).toMatchObject({ type: 'finished', outcome: 'ok' })
    expect(readFileSync(join(work, 'catalog.txt'), 'utf8')).toBe('made by a fake')
  })

  it('is not installed once its folder is gone', async () => {
    const fake = await adapter()
    rmSync(join(dir, 'fake'), { recursive: true })
    expect(await fake.status()).toMatchObject({ installed: false })
    writeFileSync(join(dir, 'unrelated.txt'), '')
    expect(installedAgents(dir)).toEqual([])
  })
})
