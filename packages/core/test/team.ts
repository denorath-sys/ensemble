// A project with a team of stand-in agents, for tests of what they do together.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createAdapters } from '@ensemble/adapters'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { openDatabase, ProjectStore, TaskRunner, type ProjectDetail } from '../src'

const adapters = createAdapters(fileURLToPath(new URL('../../adapters/test', import.meta.url)))
export const git = (...args: string[]) => execFileSync('git', args, { cwd: project.path, encoding: 'utf8' }).trim()

let dir: string
export let db: DatabaseSync
export let projects: ProjectStore
export let runner: TaskRunner
export let project: ProjectDetail
type Extra = Pick<ConstructorParameters<typeof TaskRunner>[0], 'quietLimit' | 'connectors'>
const newRunner = (extra: Extra = {}) => new TaskRunner({ db, projects, adapters, worktreeRoot: join(dir, 'worktrees'), onChange: () => {}, ...extra })
export const worktrees = () => join(dir, 'worktrees')
/** As if the app was closed and opened again. */
export async function restart(extra: Extra = {}): Promise<void> {
  await runner.shutdown()
  runner = newRunner(extra)
}
export const team = () => runner.team(project.id)
export const agent = (role: string) => team().agents.find((a) => a.role === role)!
export const start = (role: string, ...prompt: string[]) => runner.startTask({ agentId: agent(role).id, prompt: prompt.join('\n') })
export const task = (title: string) => team().tasks.find((t) => t.title === title)!
export const idle = () => vi.waitFor(() => expect(runner.busy).toBe(false), { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 20 })
export const until = (check: () => void) => vi.waitFor(check, { timeout: process.platform === 'win32' ? 60_000 : 8000, interval: 5 })
export const said = (role: string) => agent(role).activity.flatMap(({ event }) => (event.type === 'text' ? [event.text] : [])).join('\n')
export const statuses = () => Object.fromEntries(team().tasks.map((t) => [t.title, t.status]))
/** A prompt line that makes a stand-in agent use a team tool. */
export const tool = (name: string, input: object) => `TEAM ${name} ${JSON.stringify(input)}`
export const hand = (to: string, title: string, instructions = title, after: string[] = []) => tool('hand_off_task', { to, title, instructions, after })
export const ask = (question: string, options: string[] = []) => tool('ask_user', { question, options })
export const level = (approvalLevel: 'auto' | 'big_decisions' | 'every_step') => projects.update(project.id, { approvalLevel })

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-team-')))
  db = openDatabase(join(dir, 'test.db'))
  projects = new ProjectStore(db)
  runner = newRunner()
  project = await projects.create({ name: 'Game', goal: 'A dice game', parentDir: dir, approvalLevel: 'big_decisions' })
  // The manager echoes what it is told, so the tests can read it.
  runner.addAgent({ projectId: project.id, adapter: 'opencode', role: 'Manager', manager: true })
  runner.addAgent({ projectId: project.id, adapter: 'claude-code', role: 'Coder' })
  runner.addAgent({ projectId: project.id, adapter: 'codex', role: 'Tester' })
})
afterEach(async () => {
  await runner.shutdown()
  db.close()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

