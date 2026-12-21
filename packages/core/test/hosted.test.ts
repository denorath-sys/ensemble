import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Connectors, ELEVENLABS, type Secrets } from '../src/connectors'
// @ts-expect-error A plain script, shared with the app test.
import { CLIENT_ID, startHosted } from './fake-hosted.mjs'
import { db, idle, level, project, restart, runner, said, start, task, team, tool } from './team'

interface Hosted { url: string; base: string; log: string[]; close(): void }
let hosted: Hosted
let connectors: Connectors
let keys: Map<string, string>
let opened: URL[]

const secrets = (): Secrets => ({
  available: () => true, get: (n) => keys.get(n) ?? null, set: (n, v) => { keys.set(n, v) }, remove: (n) => { keys.delete(n) }
})

/** The browser: the stand-in service approves at once and sends it back to Ensemble. */
const browser = (url: URL) => { opened.push(url); void fetch(url).catch(() => {}) }

async function make(service: Hosted, open = browser): Promise<Connectors> {
  return new Connectors({
    db, secrets: secrets(), findProgram: () => null, openUrl: open,
    oauth: { metadataUrl: CLIENT_ID, ports: [47615, 47616, 47617] },
    presets: [{ ...ELEVENLABS, hosted: { ...ELEVENLABS.hosted!, url: service.url, fileHosts: ['127.0.0.1'] } }]
  })
}

beforeEach(async () => {
  keys = new Map()
  opened = []
  hosted = await startHosted()
  connectors = await make(hosted)
  await restart({ connectors })
})
afterEach(async () => {
  await connectors.close()
  hosted.close()
})

const sound = tool('elevenlabs_creative_generate_in_flow', { prompt: 'Door creak', node_type: 'sfx', model_id: 'eleven_text_to_sound_v3' })

it('signs in through the service’s own page, and keeps only tokens, encrypted with the keys', async () => {
  expect(connectors.list()[0]).toMatchObject({ way: null, account: { available: true, signedIn: false }, hasKey: false })
  await connectors.signIn('elevenlabs')
  expect(opened).toHaveLength(1)
  expect(opened[0]!.searchParams.get('client_id')).toBe(CLIENT_ID)
  expect(opened[0]!.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:47615/callback')
  expect(hosted.log[0]).toBe(`authorize ${CLIENT_ID} text_to_speech flows image_video_generation voice_generation user_read`)
  expect([...keys.keys()]).toEqual(['connector:elevenlabs:account'])
  expect(keys.get('connector:elevenlabs:account')).toMatch(/"access_token":"at_/)

  await idle()
  const view = connectors.list()[0]!
  expect(view).toMatchObject({ way: 'account', account: { signedIn: true, signingIn: false }, problem: null })
  // Only tools that make something, or look something up. Agents never set flows or skip the estimate.
  expect(view.tools).toEqual([{ name: 'elevenlabs_creative_generate_in_flow', paid: true }, { name: 'elevenlabs_creative_list_voices', paid: false }])
  const offered = (await connectors.tools())[0]!.inputSchema as { properties: Record<string, { enum?: string[] }> }
  expect(Object.keys(offered.properties)).toEqual(['prompt', 'generations_count', 'model_id', 'node_type'])
  expect(offered.properties.node_type!.enum).toEqual(['image-generation', 'tts', 'sfx', 'music']) // No video.

  // A key cannot be added on top; signing out forgets the tokens.
  await expect(connectors.setKey('elevenlabs', 'sk_x')).rejects.toThrow(/Sign out first/)
  await connectors.signOut('elevenlabs')
  expect(keys.size).toBe(0)
  expect(connectors.list()[0]).toMatchObject({ way: null, tools: [] })
})

it('stays signed in when the app starts again', async () => {
  await connectors.signIn('elevenlabs')
  await connectors.close()
  connectors = await make(hosted, () => { throw new Error('No sign-in page should open') })
  expect((await connectors.tools()).map((t) => t.name)).toContain('elevenlabs_creative_generate_in_flow')
})

it('says when the user cancels at the service', async () => {
  const denying: Hosted = await startHosted({ deny: true })
  await connectors.close()
  connectors = await make(denying)
  await expect(connectors.signIn('elevenlabs')).rejects.toThrow('Signing in was cancelled.')
  expect(keys.size).toBe(0)
  denying.close()
})

it('says what one use costs before the user approves, then waits for the file and saves it', async () => {
  await connectors.signIn('elevenlabs')
  level('auto')
  await start('Coder', 'Sounds', sound)
  await idle()
  expect(team().questions).toMatchObject([{ text: 'ElevenLabs: Make the sound “Door creak”', cost: `${ELEVENLABS.cost} This one costs about 41 credits.` }])
  expect(task('Sounds')).toMatchObject({ status: 'blocked', waitsFor: 'answer' })
  expect(hosted.log.filter((l) => l.startsWith('generate'))).toEqual([]) // Only priced so far.

  await runner.answerQuestion(team().questions[0]!.id, 'Approve')
  await idle()
  expect(hosted.log.filter((l) => l.startsWith('generate'))).toEqual(['generate sfx Door creak'])
  expect(db.prepare('SELECT answer FROM approvals').get()).toEqual({ answer: 'The user approved it. Saved media/door-creak.mp3 (1 KB) in your folder.\nIt used 40 ElevenLabs credits.' })
  expect(task('Sounds').status).toBe('done')
  expect(readFileSync(join(project.path, 'media', 'door-creak.mp3'), 'utf8')).toBe('sound content.mp3')
})

it('uses free tools at once', async () => {
  await connectors.signIn('elevenlabs')
  await start('Coder', 'Voices', tool('elevenlabs_creative_list_voices', {}))
  await idle()
  expect(team().questions).toEqual([])
  expect(said('Coder')).toContain('Arthur')
  expect(existsSync(join(project.path, 'media'))).toBe(false)
})
