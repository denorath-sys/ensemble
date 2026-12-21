import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Connectors, ELEVENLABS, type Secrets } from '../src/connectors'
import { db, idle, level, project, restart, runner, said, start, task, team, tool, worktrees } from './team'

const fake = fileURLToPath(new URL('fake-connector.mjs', import.meta.url))
let connectors: Connectors
let keys: Map<string, string>
let log: string

/** Kept in memory here. The app keeps keys in the OS keychain. */
const secrets = (): Secrets => ({
  available: () => true, get: (n) => keys.get(n) ?? null, set: (n, v) => { keys.set(n, v) }, remove: (n) => { keys.delete(n) }
})

beforeEach(async () => {
  keys = new Map()
  log = join(worktrees(), '..', 'connector.log')
  writeFileSync(log, '')
  connectors = new Connectors({
    db, secrets: secrets(),
    presets: [{ ...ELEVENLABS, program: { name: 'node', url: '' }, args: [fake], env: { ...ELEVENLABS.env, FAKE_CONNECTOR_LOG: log } }],
    findProgram: (name) => (name === 'node' ? process.execPath : null)
  })
  await restart({ connectors })
})
afterEach(() => connectors.close())

const sound = tool('elevenlabs_text_to_sound_effects', { text: 'door creak', duration_seconds: 3 })
/** What the agent was told when it went on. */
const told = () => ({ ...db.prepare('SELECT answer, told FROM approvals').get() })
const used = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)

it('keeps the key out of the database, and tries it at once', async () => {
  expect(connectors.list()[0]).toMatchObject({ id: 'elevenlabs', hasKey: false, ask: true, tools: [], program: null, cost: expect.stringMatching(/bills per use/) })
  await expect(connectors.setKey('elevenlabs', 'sk_wrong')).rejects.toThrow(/could not be started.*The key was not kept/)
  expect(keys.size).toBe(0)
  await connectors.setKey('elevenlabs', ' sk_good ')
  expect(keys.get('connector:elevenlabs')).toBe('sk_good')
  expect(JSON.stringify(db.prepare('SELECT * FROM connectors').all())).not.toContain('sk_good')
  // Phone calls and the like are not offered to agents.
  expect(connectors.list()[0]!.tools).toEqual([{ name: 'elevenlabs_text_to_sound_effects', paid: true }, { name: 'elevenlabs_check_subscription', paid: false }])
  await connectors.removeKey('elevenlabs')
  expect(connectors.list()[0]).toMatchObject({ hasKey: false, tools: [] })
})

it('holds a paid use until the user approves it, then puts the file in the work', async () => {
  await connectors.setKey('elevenlabs', 'sk_good')
  level('auto') // Paid uses are asked even when nothing else is.
  await start('Coder', 'Sounds', sound)
  await idle()
  expect(team().questions).toMatchObject([{ agentRole: 'Coder', text: 'ElevenLabs: Make the sound “door creak”, 3 s', options: ['Approve', 'Decline'], cost: ELEVENLABS.cost }])
  expect(task('Sounds')).toMatchObject({ status: 'blocked', waitsFor: 'answer' })
  expect(used()).toEqual([])

  await runner.answerQuestion(team().questions[0]!.id, 'Approve')
  await idle()
  expect(told()).toEqual({ answer: 'The user approved it. Saved media/sfx_door.mp3 (1 KB) in your folder.', told: 1 })
  expect(used()).toEqual(['sound door creak'])
  expect(task('Sounds').status).toBe('done')
  expect(readFileSync(join(project.path, 'media', 'sfx_door.mp3'), 'utf8')).toBe('sound of door creak, 3s')
})

it('goes on without it when the user says no', async () => {
  await connectors.setKey('elevenlabs', 'sk_good')
  await start('Coder', 'Sounds', sound)
  await idle()
  await runner.answerQuestion(team().questions[0]!.id, 'Decline')
  await idle()
  expect(told()).toEqual({ answer: expect.stringMatching(/^The user said no to this\./), told: 1 })
  expect(task('Sounds').status).toBe('done')
  expect(used()).toEqual([])
  expect(existsSync(join(project.path, 'media'))).toBe(false)
})

it('uses free tools at once, and paid ones too when the user chose not to be asked', async () => {
  await connectors.setKey('elevenlabs', 'sk_good')
  connectors.setAsk('elevenlabs', false)
  await start('Coder', 'Sounds', tool('elevenlabs_check_subscription', {}), sound)
  await idle()
  expect(team().questions).toEqual([])
  expect(said('Coder')).toContain('"character_limit": 1000')
  expect(used()).toEqual(['subscription', 'sound door creak'])
  expect(existsSync(join(project.path, 'media', 'sfx_door.mp3'))).toBe(true)
})

it('offers nothing before a key is added', async () => {
  await start('Coder', 'Sounds', sound)
  await idle()
  expect(said('Coder')).toMatch(/not found|Unknown tool|not available/i)
  expect(team().questions).toEqual([])
})
