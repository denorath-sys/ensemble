import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createAdapters } from '@ensemble/adapters'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Chats, openDatabase, ProjectStore, type Chat } from '../src'

// The real adapters with stand-ins for the CLIs: no account and no usage.
const adapters = createAdapters(fileURLToPath(new URL('../../adapters/test', import.meta.url)))

let dir: string
let db: DatabaseSync
let projects: ProjectStore
let chats: Chats
let changes: string[]
const newChats = () => new Chats({ db, projects, adapters, chatRoot: join(dir, 'chats'), onChange: (id) => changes.push(id) })
const answered = (id: string, count: number) => vi.waitFor(() => {
  const chat = chats.get(id)
  expect(chat.messages.filter((m) => m.adapter && m.status !== 'working')).toHaveLength(count)
  return chat
}, { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 20 })
const answers = (chat: Chat) => chat.messages.filter((m) => m.adapter).map((m) => [m.adapter, m.status, m.text])

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-chats-')))
  process.env.FAKE_CLAUDE_HOME = dir
  for (const marker of ['signed-in', 'codex-signed-in']) writeFileSync(join(dir, marker), '')
  db = openDatabase(join(dir, 'test.db'))
  projects = new ProjectStore(db)
  changes = []
  chats = newChats()
})
afterEach(async () => {
  await chats.shutdown()
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

it('talks in an empty folder of its own, and the agent remembers', async () => {
  const chat = await chats.create({ with: ['claude-code'] })
  expect(existsSync(join(dir, 'chats', chat.id))).toBe(true)
  chats.send({ chatId: chat.id, text: 'TALK names for a sea game', with: ['claude-code'] })
  expect(chats.list()[0]).toMatchObject({ title: 'TALK names for a sea game', working: true })
  let now = await answered(chat.id, 1)
  expect(answers(now)).toEqual([['claude-code', 'done', 'First, Claude says: names for a sea game']])
  expect(changes).toContain('chats')

  chats.send({ chatId: chat.id, text: 'TALK shorter', with: ['claude-code'] })
  now = await answered(chat.id, 2)
  expect(answers(now)[1]).toEqual(['claude-code', 'done', 'Again, Claude says: shorter'])
  expect(now.title).toBe('TALK names for a sea game')
  // Nothing was written: the agent could only read.
  expect(existsSync(join(dir, 'chats', chat.id, 'talk.txt'))).toBe(false)

  await chats.remove(chat.id)
  expect(chats.list()).toEqual([])
  expect(existsSync(join(dir, 'chats', chat.id))).toBe(false)
})

it('asks several agents at once, then goes on with one', async () => {
  const chat = await chats.create({ with: ['claude-code', 'codex', 'opencode'] })
  chats.send({ chatId: chat.id, text: 'TALK three names', with: ['claude-code', 'codex', 'opencode'] })
  let now = await answered(chat.id, 3)
  expect(now.messages.filter((m) => m.adapter).every((m) => m.replyTo === now.messages[0]!.id)).toBe(true)
  expect(answers(now).map((a) => a[2])).toEqual([
    'First, Claude says: three names', 'First, Codex says: three names', expect.stringMatching(/^First, .* says: three names$/)
  ])
  expect(chats.choose(chat.id, ['codex']).with).toEqual(['codex'])
  chats.send({ chatId: chat.id, text: 'TALK the second one', with: ['codex'] })
  now = await answered(chat.id, 4)
  expect(answers(now)[3]).toEqual(['codex', 'done', 'Again, Codex says: the second one'])
})

it('tells an agent what it missed', async () => {
  const chat = await chats.create({ with: ['claude-code'] })
  chats.send({ chatId: chat.id, text: 'TALK first question', with: ['claude-code'] })
  await answered(chat.id, 1)
  const prompts: string[] = []
  const codex = adapters.find((a) => a.id === 'codex')!
  const start = codex.start.bind(codex)
  const spy = vi.spyOn(codex, 'start').mockImplementation((o) => { prompts.push(o.prompt); return start(o) })
  chats.send({ chatId: chat.id, text: 'TALK what do you think?', with: ['codex'] })
  await answered(chat.id, 2)
  spy.mockRestore()
  expect(prompts[0]).toBe([
    'Earlier in this conversation, which you did not take part in:', '',
    'User: TALK first question', '', 'Claude Code: First, Claude says: first question', '',
    'Now the user says:', 'TALK what do you think?'
  ].join('\n'))
})

it('reminds an agent of its answer that was stopped halfway', async () => {
  const chat = await chats.create({ with: ['claude-code'] })
  const claude = adapters.find((a) => a.id === 'claude-code')!
  const prompts: string[] = []
  const start = claude.start.bind(claude)
  const spy = vi.spyOn(claude, 'start').mockImplementation((o) => { prompts.push(o.prompt); return start(o) })
  vi.stubEnv('FAKE_TYPE_MS', '100')
  let typed = ''
  chats = new Chats({ db, projects, adapters, chatRoot: join(dir, 'chats'), onChange: () => {}, onTyping: (_, text) => { typed = text } })
  chats.send({ chatId: chat.id, text: `TALK ${'one two three '.repeat(200)}`, with: ['claude-code'] })
  await vi.waitFor(() => expect(typed).toContain('three'), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 5 })
  chats.stop(chat.id)
  const [, , half] = answers(await answered(chat.id, 1))[0]!
  expect(half).toMatch(/^First, Claude says: one two three/)
  vi.unstubAllEnvs()

  chats.send({ chatId: chat.id, text: 'TALK go on', with: ['claude-code'] })
  await answered(chat.id, 2)
  expect(prompts[1]).toMatch(/^Earlier in this conversation:\n\nUser: TALK one/)
  expect(prompts[1]).toContain(`\n\nYou (stopped before the end; the user saw only this part): ${half}\n\nNow the user says:\nTALK go on`)
  // Once it has finished an answer, it is not told again.
  chats.send({ chatId: chat.id, text: 'TALK more', with: ['claude-code'] })
  await answered(chat.id, 3)
  expect(prompts[2]).toBe('TALK more')
  spy.mockRestore()
})

it('reads a project without changing it', async () => {
  const project = await projects.create({ name: 'Harbour', goal: 'A harbour game', parentDir: dir, approvalLevel: 'auto' })
  const chat = await chats.create({ projectId: project.id, with: ['codex'] })
  chats.send({ chatId: chat.id, text: 'TALK what is here?', with: ['codex'] })
  await answered(chat.id, 1)
  expect(chats.ofProject(project.id)?.id).toBe(chat.id)
  expect(existsSync(join(project.path, 'talk.txt'))).toBe(false)
  expect(changes).toContain(project.id)
  // Removing the chat leaves the project folder alone.
  await chats.remove(chat.id)
  expect(existsSync(project.path)).toBe(true)
})

it('stops, says what is not connected, and recovers after a restart', async () => {
  rmSync(join(dir, 'codex-signed-in'))
  const chat = await chats.create({ with: ['codex'] })
  chats.send({ chatId: chat.id, text: 'TALK hi', with: ['codex'] })
  expect(answers(await answered(chat.id, 1))[0]).toEqual(['codex', 'failed', 'Codex is not connected. Connect it on the Agents page.'])
  expect(() => chats.send({ chatId: chat.id, text: '  ', with: ['codex'] })).toThrow('Write a message first.')
  expect(() => chats.send({ chatId: chat.id, text: 'x', with: [] })).toThrow('Choose at least one agent')

  process.env.FAKE_TALK_MS = '5000'
  chats.send({ chatId: chat.id, text: 'TALK slow', with: ['claude-code'] })
  expect(() => chats.send({ chatId: chat.id, text: 'TALK again', with: ['claude-code'] })).toThrow('Wait for the answer')
  await vi.waitFor(() => expect(chats.get(chat.id).messages.at(-1)!.step).toBe('Reading README.md'), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 20 })
  chats.stop(chat.id)
  delete process.env.FAKE_TALK_MS
  expect(answers(await answered(chat.id, 2))[1]).toEqual(['claude-code', 'stopped', 'Stopped.'])

  // An answer still being written when Ensemble closed.
  db.prepare("UPDATE chat_messages SET status = 'working', text = '' WHERE id = (SELECT max(id) FROM chat_messages)").run()
  chats = newChats()
  expect(answers(chats.get(chat.id))[1]).toEqual(['claude-code', 'stopped', 'Ensemble was closed while this was being answered.'])
})
