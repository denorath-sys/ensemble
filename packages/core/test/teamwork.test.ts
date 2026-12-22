import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createAdapters } from '@ensemble/adapters'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openDatabase, ProjectStore, TaskRunner, type ProjectDetail } from '../src'
import { withBlock } from '../src/instructions'
import { Questions } from '../src/questions'
import { MAX_HANDOFFS, Teamwork } from '../src/teamwork'

const adapters = createAdapters(fileURLToPath(new URL('../../adapters/test', import.meta.url)))
const git = (...args: string[]) => execFileSync('git', args, { cwd: project.path, encoding: 'utf8' }).trim()

let dir: string
let db: DatabaseSync
let projects: ProjectStore
let runner: TaskRunner
let project: ProjectDetail
const newRunner = () => new TaskRunner({ db, projects, adapters, worktreeRoot: join(dir, 'worktrees'), onChange: () => {} })
const team = () => runner.team(project.id)
const agent = (role: string) => team().agents.find((a) => a.role === role)!
const start = (role: string, prompt: string) => runner.startTask({ agentId: agent(role).id, prompt })
const task = (title: string) => team().tasks.find((t) => t.title === title)!
const idle = () => vi.waitFor(() => expect(runner.busy).toBe(false), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 20 })
const said = (role: string) => agent(role).activity.flatMap(({ event }) => (event.type === 'text' ? [event.text] : [])).join('\n')
/** A prompt line that makes a stand-in agent use a team tool. */
const tool = (name: string, input: object) => `TEAM ${name} ${JSON.stringify(input)}`
const hand = (to: string, title: string, instructions = title) => tool('hand_off_task', { to, title, instructions })

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-teamwork-')))
  db = openDatabase(join(dir, 'test.db'))
  projects = new ProjectStore(db)
  runner = newRunner()
  project = await projects.create({ name: 'Game', goal: 'A dice game', parentDir: dir, approvalLevel: 'auto' })
  runner.addAgent({ projectId: project.id, adapter: 'claude-code', role: 'Coder' })
  runner.addAgent({ projectId: project.id, adapter: 'opencode', role: 'Writer' })
})
afterEach(async () => {
  await runner.shutdown()
  db.close()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

it('hands a task on once the first agent’s work is in the project, and back again', async () => {
  await start('Coder', `Make a page\n${hand('writer', 'Write the text', `Write it\n${hand('Coder', 'Use the text')}`)}`)
  await vi.waitFor(() => expect(task('Write the text')).toMatchObject({ status: 'todo', from: 'Coder', agentRole: 'Writer', waitsFor: 'previous' }), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 5 })
  await idle()
  expect(team().tasks.map((t) => [t.title, t.agentRole, t.from, t.status])).toEqual([
    ['Use the text', 'Coder', 'Writer', 'done'], ['Write the text', 'Writer', 'Coder', 'done'], ['Make a page', 'Coder', null, 'done']
  ])
  // The Writer's copy already held the Coder's page when it started.
  const merge = git('log', '--format=%H', '--grep=Write the text', '--merges')
  expect(git('ls-tree', '--name-only', `${merge}^2`)).toContain('index.html')
  expect(projects.get(project.id).checkpoints.map((c) => c.label)).toContain('Write the text')
})

it('gives messages to a working teammate at once, and to others with their next task', async () => {
  const enough = join(dir, 'enough') // The Writer works until the messages are there, however slow the computer is.
  vi.stubEnv('FAKE_WORK_UNTIL', enough)
  await start('Writer', 'Write it')
  await vi.waitFor(() => expect(said('Writer')).toContain('Starting the work.'), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 10 })
  await start('Coder', `NOTHING\n${tool('post_message', { to: 'the Writer', text: 'The hero is called Bo.' })}\n${tool('post_message', { to: 'Writer', text: 'The hero is called Bo.' })}`)
  await vi.waitFor(() => expect(said('Coder')).toMatch(/Sent to the Writer.*\nYou already sent this message/), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 10 })
  writeFileSync(enough, '')
  await idle()
  expect(said('Writer').match(/Finished with/g)).toHaveLength(2) // Its own task, then the message.
  expect(team().messages).toMatchObject([{ from: 'Coder', to: 'Writer', text: 'The hero is called Bo.' }])

  await start('Writer', `NOTHING\n${tool('post_message', { to: 'everyone', text: 'Page is blue.' })}\n${tool('read_messages', {})}`)
  await idle()
  expect(said('Writer')).toContain('- Coder to Writer: The hero is called Bo.\n- You to everyone: Page is blue.')
  const seen = () => (db.prepare("SELECT read_up_to FROM agents WHERE role = 'Coder'").get() as { read_up_to: number }).read_up_to
  expect(seen()).toBe(0)
  await start('Coder', 'NOTHING')
  await idle()
  expect(seen()).toBe(2)
})

it('shows the team and its tasks, and refuses what makes no sense', async () => {
  await start('Coder', ['Look around', tool('list_tasks', {}), hand('Painter', 'Paint'), hand('Coder', 'More'), hand('Writer', 'Same'), hand('Writer', 'Same')].join('\n'))
  await idle()
  expect(said('Coder')).toContain('Team: Coder (you), Writer')
  expect(said('Coder')).toContain('- [in progress] Coder: Look around (your task now)')
  expect(said('Coder')).toContain('There is no “Painter” in the team. Your teammates: Writer.')
  expect(said('Coder')).toContain('That is your own role.')
  expect(said('Coder')).toContain('The Writer already has this task from you.')
  expect(team().tasks).toHaveLength(2)
})

it('stops two agents from handing work back and forth for ever', async () => {
  await start('Coder', 'NOTHING')
  await idle()
  projects.update(project.id, { approvalLevel: 'every_step' })
  const teamwork = new Teamwork({ db, projects, questions: new Questions(db), connectors: null, onMessage: () => {}, onChange: () => {} })
  let last = team().tasks[0]!
  const next = async (n: number) => {
    const to = last.agentRole === 'Coder' ? 'Writer' : 'Coder'
    await teamwork.handOffTask({ projectId: project.id, agentId: last.agentId, taskId: last.id }, { to, title: `Step ${n}`, instructions: 'Go on', after: [] })
    last = task(`Step ${n}`)
  }
  for (let n = 1; n <= MAX_HANDOFFS; n++) await next(n)
  await expect(next(99)).rejects.toThrow(/already handed on many times/)
  expect(team().tasks).toHaveLength(MAX_HANDOFFS + 1)
})

it('waits when the first task is not finished, and lets the user start or drop the next', async () => {
  vi.stubEnv('FAKE_TEAM_MS', '30000')
  await start('Coder', `Make a page\n${hand('Writer', 'Text A')}\n${hand('Writer', 'Text B')}`)
  await vi.waitFor(() => expect(team().tasks).toHaveLength(3), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 10 })
  runner.stopTask(task('Make a page').id)
  await idle()
  expect(task('Text A')).toMatchObject({ status: 'todo', waitsFor: 'previous' })
  runner.cancelTask(task('Text B').id)
  expect(task('Text B').status).toBe('cancelled')
  await runner.continueTask(task('Text A').id)
  await idle()
  expect(task('Text A').status).toBe('done')
  expect(() => runner.cancelTask(task('Text A').id)).toThrow(/already started/)
})

it('asks first at the level “every step”, and starts by itself when that changes', async () => {
  projects.update(project.id, { approvalLevel: 'every_step' })
  await start('Coder', `NOTHING\n${hand('Writer', 'Text')}`)
  await idle()
  expect(said('Coder')).toContain('the user decides when it starts')
  expect(task('Text')).toMatchObject({ status: 'todo', waitsFor: 'user' })
  projects.update(project.id, { approvalLevel: 'auto' })
  runner.startWaiting()
  await idle()
  expect(task('Text').status).toBe('done')
})

it('keeps waiting tasks when the app restarts, and starts none by itself', async () => {
  projects.update(project.id, { approvalLevel: 'every_step' })
  await start('Coder', `NOTHING\n${hand('Writer', 'Text')}`)
  await idle()
  projects.update(project.id, { approvalLevel: 'auto' })
  runner = newRunner()
  runner.startWaiting()
  expect(runner.busy).toBe(false)
  expect(task('Text')).toMatchObject({ status: 'todo', waitsFor: 'user' })
  await runner.continueTask(task('Text').id)
  await idle()
  expect(task('Text').status).toBe('done')
})

it('drops the waiting tasks of an agent that leaves', async () => {
  projects.update(project.id, { approvalLevel: 'every_step' })
  await start('Coder', `NOTHING\n${hand('Writer', 'Text')}`)
  await idle()
  await runner.removeAgent(agent('Writer').id)
  expect(task('Text')).toMatchObject({ status: 'cancelled', result: 'The Writer left the team.' })
  // Alone and never allowed to ask, an agent gets no tools.
  projects.update(project.id, { approvalLevel: 'auto' })
  await start('Coder', `NOTHING\n${tool('list_tasks', {})}`)
  await idle()
  expect(said('Coder')).toBe('no team')
})

it('tells the next agent who handed it the task, what was done, and what it missed', async () => {
  await start('Coder', `Make a page\n${tool('post_message', { to: 'Writer', text: 'Blue.' })}\n${hand('Writer', 'Text', 'ECHO the task')}`)
  await idle()
  expect(said('Writer')).toContain('ECHO the task\n\nThe Coder handed you this task. Their work is already in your folder. Their summary:\nThe page is ready.')
  expect(said('Writer')).toContain('Messages that came in (from your teammates, unless it says the user):\n- Coder: Blue.')
  expect(said('Writer')).toContain('You are the Writer')
  expect(said('Writer')).toContain('Your teammates: Coder (Claude Code).')
})

it('writes the instruction files, and leaves the user’s own text alone', async () => {
  writeFileSync(join(project.path, 'AGENTS.md'), '# Mine\n\nUse tabs.\n')
  symlinkSync('AGENTS.md', join(project.path, 'GEMINI.md'))
  git('add', '-A')
  git('-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qm', 'mine')
  await start('Coder', 'NOTHING')
  await idle()
  const read = (name: string) => readFileSync(join(project.path, name), 'utf8')
  expect(read('AGENTS.md')).toMatch(/^# Mine\n\nUse tabs\.\n\n<!-- ensemble:start -->\n/)
  expect(read('AGENTS.md')).toContain('**Goal:** A dice game')
  expect(read('AGENTS.md')).toContain('- Coder (Claude Code)\n- Writer (OpenCode)')
  expect(read('CLAUDE.md')).toContain('@AGENTS.md')
  expect(git('status', '--porcelain')).toBe('')
  expect(git('log', '-1', '--format=%s')).toBe('Team instructions updated')

  // Nothing new to say: no new commit. A new goal: only the block changes.
  const before = git('rev-parse', 'HEAD')
  await start('Coder', 'NOTHING')
  await idle()
  expect(git('rev-parse', 'HEAD')).toBe(before)
  projects.update(project.id, { goal: 'Chess --> now' })
  await start('Coder', 'NOTHING')
  await idle()
  expect(read('AGENTS.md')).toContain('**Goal:** Chess  now')
  expect(read('AGENTS.md').match(/ensemble:start/g)).toHaveLength(1)
  expect(read('AGENTS.md')).toContain('Use tabs.')
})

it('replaces only its own block', () => {
  const once = withBlock('a\n', 'x')
  expect(once).toBe('a\n\n<!-- ensemble:start -->\nx\n<!-- ensemble:end -->\n')
  expect(withBlock(`${once}b\n`, 'y')).toBe('a\n\n<!-- ensemble:start -->\ny\n<!-- ensemble:end -->\nb\n')
  expect(withBlock('', 'x')).toBe('<!-- ensemble:start -->\nx\n<!-- ensemble:end -->\n')
})
