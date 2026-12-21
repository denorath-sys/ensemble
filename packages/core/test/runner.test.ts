import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createAdapters } from '@ensemble/adapters'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openDatabase, ProjectStore, TaskRunner, type ProjectDetail } from '../src'

// The real adapters with stand-ins for the CLIs, so the whole path is covered without using a plan.
const adapters = createAdapters(fileURLToPath(new URL('../../adapters/test', import.meta.url)))
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

let dir: string
let db: DatabaseSync
let projects: ProjectStore
let runner: TaskRunner
let project: ProjectDetail
const newRunner = () => new TaskRunner({ db, projects, adapters, worktreeRoot: join(dir, 'worktrees'), onChange: () => {} })
const agentId = (role = 'Coder') => runner.team(project.id).agents.find((a) => a.role === role)!.id
const start = (prompt: string, saveChanges = false, role?: string) => runner.startTask({ agentId: agentId(role), prompt, saveChanges })
const task = () => runner.team(project.id).tasks[0]!
const idle = () => vi.waitFor(() => expect(runner.busy).toBe(false), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 20 })
const untilTool = () => vi.waitFor(() =>
  expect(runner.team(project.id).agents[0]!.activity.some((a) => a.event.type === 'tool')).toBe(true), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 20 })

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-runner-')))
  db = openDatabase(join(dir, 'test.db'))
  projects = new ProjectStore(db)
  runner = newRunner()
  project = await projects.create({ name: 'Game', goal: 'Fun', parentDir: dir, approvalLevel: 'auto' })
  runner.addAgent({ projectId: project.id, adapter: 'claude-code', role: 'Coder' })
})
afterEach(async () => {
  await runner.shutdown()
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

it('runs a task in its own copy, then merges it as a checkpoint', async () => {
  expect(await start('Make a page\nwith a title')).toEqual({ status: 'started' })
  expect(existsSync(join(project.path, 'index.html'))).toBe(false)
  await idle()
  expect(task()).toMatchObject({ title: 'Make a page', status: 'done', result: 'The page is ready.', canContinue: false })
  expect(readFileSync(join(project.path, 'index.html'), 'utf8')).toBe('<h1>Hello</h1>')
  expect(git(project.path, 'status', '--porcelain')).toBe('')
  expect(git(project.path, 'branch', '--list', 'ensemble/*')).toBe('')
  const { checkpoints } = projects.get(project.id)
  expect(checkpoints.map((c) => c.label)).toEqual(['Make a page', 'Project created'])
  expect(checkpoints[0]!.commitSha).toBe(git(project.path, 'rev-parse', 'HEAD'))
  expect(db.prepare('SELECT input_tokens FROM usage_samples').get()).toMatchObject({ input_tokens: 10 })
})

it('adds no checkpoint when nothing changed', async () => {
  await start('NOTHING')
  await idle()
  expect(task().status).toBe('done')
  expect(projects.get(project.id).checkpoints).toHaveLength(1)
})

it('asks before saving the user’s own changes, and leaves secrets out', async () => {
  writeFileSync(join(project.path, 'mine.txt'), 'x')
  rmSync(join(project.path, '.gitignore'))
  writeFileSync(join(project.path, '.env'), 'KEY=1')
  expect(await start('Make a page')).toEqual({ status: 'needs_save' })
  expect(runner.team(project.id).tasks).toEqual([])
  await start('Make a page', true)
  await idle()
  expect(projects.get(project.id).checkpoints.map((c) => c.label)).toEqual(['Make a page', 'Your changes', 'Project created'])
  expect(git(project.path, 'ls-files')).toBe('AGENTS.md\nCLAUDE.md\nGEMINI.md\nREADME.md\nindex.html\nmine.txt')
})

it('allows one task at a time for each agent', async () => {
  await start('Make a page')
  await expect(start('Another')).rejects.toThrow(/still working/)
})

it('keeps unfinished work when stopped, and continues from it', async () => {
  await start('SLOW')
  await untilTool()
  runner.stopTask(task().id)
  await idle()
  expect(task()).toMatchObject({ status: 'blocked', result: 'Stopped.', canContinue: true })
  expect(existsSync(join(project.path, 'half.txt'))).toBe(false)
  await runner.continueTask(task().id)
  await idle()
  expect(task().status).toBe('done')
  expect(readFileSync(join(project.path, 'index.html'), 'utf8')).toBe('resumed after half')
})

it('can be stopped before the agent has started', async () => {
  await start('SLOW')
  runner.stopTask(task().id)
  await idle()
  expect(task().status).toBe('blocked')
})

it('recovers after the app was killed', async () => {
  await start('SLOW')
  await untilTool()
  // A second runner on the same data is what the next app start sees.
  const next = newRunner()
  expect(next.team(project.id)).toMatchObject({
    agents: [{ status: 'stopped' }], tasks: [{ status: 'blocked', canContinue: true, result: 'Ensemble was closed while this was running.' }]
  })
})

it('saves work and says why when the app closes', async () => {
  await start('SLOW')
  await untilTool()
  await runner.shutdown()
  expect(task()).toMatchObject({ status: 'blocked', canContinue: true, result: 'Ensemble was closed while this was running.' })
  runner = newRunner()
})

it('reports a provider limit and lets the user continue', async () => {
  await start('FAIL')
  await idle()
  expect(task()).toMatchObject({ status: 'blocked', result: 'You have hit your session limit', canContinue: true })
  expect(runner.team(project.id).agents[0]!.status).toBe('error')
})

it('never merges a clash by itself, and lets the agent combine both sides', async () => {
  await start('CONFLICT')
  await untilTool()
  writeFileSync(join(project.path, 'README.md'), 'my version\n')
  git(project.path, '-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qam', 'mine')
  const untouched = () => {
    expect(readFileSync(join(project.path, 'README.md'), 'utf8').replace(/\r\n/g, '\n')).toBe('my version\n')
    expect(git(project.path, 'status', '--porcelain')).toBe('')
  }
  await idle()
  expect(task()).toMatchObject({ status: 'blocked', canContinue: true, result: expect.stringMatching(/clashes/) })
  untouched()

  // The agent leaves the conflict markers in: still not merged.
  await runner.continueTask(task().id)
  await idle()
  expect(task()).toMatchObject({ status: 'blocked', result: expect.stringMatching(/could not be combined/) })
  untouched()

  process.env.FAKE_RESOLVE = '1'
  await runner.continueTask(task().id)
  await idle()
  delete process.env.FAKE_RESOLVE
  expect(task().status).toBe('done')
  expect(readFileSync(join(project.path, 'README.md'), 'utf8').replace(/\r\n/g, '\n')).toBe('both versions\n')
})

it('forgets a project, clears the copy and keeps the folder', async () => {
  await start('Make a page')
  await expect(runner.forget(project.id)).rejects.toThrow(/Stop/)
  await idle()
  await runner.forget(project.id)
  expect(existsSync(join(dir, 'worktrees', project.id))).toBe(false)
  expect(git(project.path, 'worktree', 'list').split('\n')).toHaveLength(1)
  expect(existsSync(join(project.path, 'index.html'))).toBe(true)
})

it('lets three agents from different providers work at once, and merges all of it', async () => {
  process.env.FAKE_CLAUDE_HOME = dir
  process.env.FAKE_WORK_MS = '600'
  runner.addAgent({ projectId: project.id, adapter: 'codex', role: 'Tester' })
  runner.addAgent({ projectId: project.id, adapter: 'opencode', role: 'Writer' })
  await Promise.all([start('One'), start('Two', false, 'Tester'), start('Three', false, 'Writer')])
  await vi.waitFor(() => expect(runner.team(project.id).agents.map((a) => a.status)).toEqual(['working', 'working', 'working']))
  await idle()
  delete process.env.FAKE_WORK_MS
  expect(runner.team(project.id).tasks.map((t) => [t.title, t.agentRole, t.status]).sort()).toEqual([
    ['One', 'Coder', 'done'], ['Three', 'Writer', 'done'], ['Two', 'Tester', 'done']
  ])
  expect(git(project.path, 'ls-files').split('\n')).toEqual(expect.arrayContaining(['index.html', 'codex.txt', 'opencode.txt']))
  expect(projects.get(project.id).checkpoints).toHaveLength(4)
  expect(git(project.path, 'status', '--porcelain')).toBe('')
})

it('stops only the chosen task', async () => {
  runner.addAgent({ projectId: project.id, adapter: 'claude-code', role: 'Second' })
  await start('SLOW')
  await untilTool()
  await start('Make a page', false, 'Second')
  runner.stopTask(runner.team(project.id).tasks.find((t) => t.title === 'SLOW')!.id)
  await idle()
  expect(runner.team(project.id).tasks.map((t) => t.status)).toEqual(['done', 'blocked'])
})

it('checks roles, and limits how many work at once', async () => {
  const add = (role: string, adapter = 'claude-code') => () => runner.addAgent({ projectId: project.id, adapter, role })
  expect(add(' ')).toThrow(/role/)
  expect(add('coder')).toThrow(/already/)
  expect(add('X', 'nope')).toThrow(/Choose/)
  for (const role of ['A', 'B', 'C', 'D']) add(role)()
  for (const role of ['A', 'B', 'C', 'D']) await start('SLOW', false, role)
  await expect(start('One more')).rejects.toThrow(/4 agents/)
})

it('removes an agent but keeps its tasks and unfinished work', async () => {
  await start('SLOW')
  await untilTool()
  await expect(runner.removeAgent(agentId())).rejects.toThrow(/Stop/)
  runner.stopTask(task().id)
  await idle()
  const id = agentId()
  await runner.removeAgent(id)
  expect(runner.team(project.id).agents).toEqual([])
  expect(task()).toMatchObject({ agentRole: 'Coder', status: 'blocked', canContinue: false })
  expect(git(project.path, 'worktree', 'list').split('\n')).toHaveLength(1)
  expect(git(project.path, 'branch', '--list', 'ensemble/*')).not.toBe('')
  await expect(runner.startTask({ agentId: id, prompt: 'x' })).rejects.toThrow(/no longer/)
  runner.addAgent({ projectId: project.id, adapter: 'codex', role: 'Coder' })
})
