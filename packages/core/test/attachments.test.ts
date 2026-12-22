import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentAdapter, AgentEvent, StartOptions } from '@ensemble/adapters/types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Attachments, Chats, openDatabase, ProjectStore, TaskRunner, type ProjectDetail } from '../src'
import { safeName } from '../src/attachments'

let dir: string
let db: DatabaseSync
let projects: ProjectStore
let project: ProjectDetail
let attachments: Attachments
let runner: TaskRunner
let started: (StartOptions & { files: Record<string, string> })[]
let typed: [string | number, string][]
let play: (o: StartOptions) => AgentEvent[]
const bytes = (text: string) => new TextEncoder().encode(text)
const done: AgentEvent = { type: 'finished', outcome: 'ok', message: 'Done.', inputTokens: null, outputTokens: null }
/** An agent that only notes what it was given. */
const adapter: AgentAdapter = {
  id: 'noter', name: 'Noter', note: null,
  status: async () => ({ installed: true, version: '1', signedIn: true, billing: 'free' }),
  install: async () => {}, signIn: async () => { throw new Error('no') },
  start: async (o) => {
    const given = join(o.workdir, '.ensemble')
    started.push({ ...o, files: existsSync(given) ? Object.fromEntries(readdirSync(given).map((f) => [f, readFileSync(join(given, f), 'utf8')])) : {} })
    const events = play(o)
    return { stream: async function* () { yield* events }, send: async () => false, stop: () => {}, status: () => 'finished' }
  }
}
const idle = () => vi.waitFor(() => expect(runner.busy).toBe(false), { timeout: 8000, interval: 20 })
const give = (prompt: string, files: string[] = []) => runner.startTask({ agentId: runner.team(project.id).agents[0]!.id, prompt, attachments: files })

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-files-')))
  db = openDatabase(join(dir, 'test.db'))
  projects = new ProjectStore(db)
  attachments = new Attachments(db, join(dir, 'attachments'))
  started = []
  typed = []
  play = () => [{ type: 'started', externalId: 'x', model: null, cliVersion: null }, done]
  runner = new TaskRunner({ db, projects, adapters: [adapter], attachments, worktreeRoot: join(dir, 'worktrees'), onChange: () => {}, onTyping: (id, text) => typed.push([id, text]) })
  project = await projects.create({ name: 'Game', goal: '', parentDir: dir, approvalLevel: 'auto' })
  runner.addAgent({ projectId: project.id, adapter: 'noter', role: 'Coder' })
})
afterEach(async () => {
  await runner.shutdown()
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

it('gives a task its files in the agent’s own folder, and never puts them in the project', async () => {
  const picture = await attachments.add('My screen shot (1).png', bytes('one'))
  const same = await attachments.add('My screen shot (1).png', bytes('two'))
  const note = await attachments.add('notes.txt', bytes('three'))
  expect([picture.kind, note.kind]).toEqual(['image', 'file'])
  await give('Make it look like this', [picture.id, same.id, note.id])
  await idle()
  expect(started[0]!.files).toEqual({ 'My-screen-shot-1.png': 'one', 'My-screen-shot-1-2.png': 'two', 'notes.txt': 'three' })
  expect(started[0]!.prompt).toContain('- .ensemble/My-screen-shot-1.png (a picture)\n- .ensemble/My-screen-shot-1-2.png (a picture)\n- .ensemble/notes.txt')
  expect(started[0]!.images!.map((p) => p.slice(started[0]!.workdir.length + 1).replaceAll('\\', '/'))).toEqual(['.ensemble/My-screen-shot-1.png', '.ensemble/My-screen-shot-1-2.png'])
  expect(runner.team(project.id).tasks[0]).toMatchObject({ status: 'done', delivered: false, attachments: [{ name: 'My-screen-shot-1.png' }, {}, { name: 'notes.txt' }] })
  expect(existsSync(join(project.path, '.ensemble'))).toBe(false)
  expect(projects.get(project.id).checkpoints).toHaveLength(1)

  // The next task does not see them any more.
  await give('Something else')
  await idle()
  expect(started[1]!.files).toEqual({})
  expect(started[1]!.prompt).toBe('Something else')
})

it('refuses files that are too large, empty, unknown or sent already', async () => {
  await expect(attachments.add('big.mov', new Uint8Array(25 * 1024 * 1024 + 1))).rejects.toThrow('too large')
  await expect(attachments.add('folder', new Uint8Array())).rejects.toThrow('empty')
  await expect(give('x', ['nope'])).rejects.toThrow('no longer there')
  const { id } = await attachments.add('a.txt', bytes('a'))
  await give('x', [id])
  await idle()
  await expect(give('y', [id])).rejects.toThrow('no longer there')
  await attachments.remove(id) // Too late: it was sent.
  expect(attachments.find(id)).not.toBeNull()
  expect(runner.team(project.id).tasks).toHaveLength(1)
})

it('clears away what was never sent, and what belonged to something that is gone', async () => {
  const kept = await attachments.add('kept.txt', bytes('a'))
  await give('x', [kept.id])
  await idle()
  const left = await attachments.add('left.txt', bytes('a'))
  const taken = await attachments.add('taken.txt', bytes('a'))
  await attachments.remove(taken.id)
  writeFileSync(join(dir, 'attachments', 'stray'), '')
  expect(readdirSync(join(dir, 'attachments')).sort()).toEqual([kept.id, left.id, 'stray'].sort())
  attachments = new Attachments(db, join(dir, 'attachments'))
  expect(readdirSync(join(dir, 'attachments'))).toEqual([kept.id])
  await runner.forget(project.id)
  attachments = new Attachments(db, join(dir, 'attachments'))
  expect(readdirSync(join(dir, 'attachments'))).toEqual([])
})

it('passes on live text without storing it', async () => {
  play = () => [{ type: 'started', externalId: 'x', model: null, cliVersion: null }, { type: 'typing', text: 'Hel' }, { type: 'typing', text: 'Hello' }, { type: 'text', text: 'Hello.' }, done]
  await give('x')
  await idle()
  expect(typed.map((t) => t[1])).toEqual(['', 'Hel', 'Hello', 'Hello.'])
  expect(runner.team(project.id).agents[0]!.activity.map((a) => a.event.type)).toEqual(['started', 'text', 'finished'])
})

it('lets an agent in a chat read the files where they are, and keeps half an answer when it is stopped', async () => {
  const chats = new Chats({ db, projects, adapters: [adapter], attachments, chatRoot: join(dir, 'chats'), onChange: () => {}, onTyping: (id, text) => typed.push([id, text]) })
  const answered = (id: string) => vi.waitFor(() => { expect(chats.get(id).working).toBe(false); return chats.get(id) }, { timeout: 8000, interval: 20 })
  const chat = await chats.create({ with: ['noter'] })
  const picture = await attachments.add('cat.jpg', bytes('one'))
  chats.send({ chatId: chat.id, text: 'What is this?', with: ['noter'], attachments: [picture.id] })
  expect((await answered(chat.id)).messages[0]).toMatchObject({ text: 'What is this?', attachments: [{ id: picture.id, kind: 'image' }] })
  const path = attachments.find(picture.id)!
  expect(started[0]).toMatchObject({ readOnly: true, readDirs: [join(dir, 'attachments', picture.id)], images: [path] })
  expect(started[0]!.prompt).toBe(`What is this?\n\nThe user attached these files. Look at each one before you answer:\n- ${path} (a picture)`)

  play = () => [{ type: 'typing', text: 'Half an ans' }, { type: 'finished', outcome: 'stopped', message: 'Stopped.', inputTokens: null, outputTokens: null }]
  chats.send({ chatId: chat.id, text: 'And now?', with: ['noter'] })
  chats.stop(chat.id)
  await answered(chat.id)
  // Stopped before it even started: nothing to keep. Without the stop, what was written stays.
  expect(started[1]?.images ?? []).toEqual([])
  chats.send({ chatId: chat.id, text: 'Again', with: ['noter'] })
  const now = await answered(chat.id)
  expect(started.at(-1)).toMatchObject({ readDirs: [join(dir, 'attachments', picture.id)], images: [] })
  expect(typed.at(-1)).toEqual([now.messages.at(-1)!.id, 'Half an ans'])
  await chats.remove(chat.id)
  expect(attachments.find(picture.id)).toBeNull()
})

it('makes names that work everywhere', () => {
  expect(safeName('Ekran Görüntüsü 2026.PNG')).toBe('Ekran-Görüntüsü-2026.PNG')
  expect(safeName('../../etc/passwd')).toBe('passwd')
  expect(safeName('C:\\x\\..')).toBe('file')
  expect(safeName('.env')).toBe('env')
  expect(safeName('con.txt')).toBe('file-con.txt')
  expect(safeName(`${'a'.repeat(300)}.pdf`)).toBe(`${'a'.repeat(60)}.pdf`)
  expect(safeName("it's $(rm).txt")).toBe('it-s-rm.txt')
})
