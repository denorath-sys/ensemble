import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentAdapter, UsageLimit } from '@ensemble/adapters/types'
import { openDatabase } from '../src/db'
import { Estimates } from '../src/estimates'

let db: DatabaseSync
let estimates: Estimates
let now = 1000

beforeEach(() => {
  db = openDatabase(':memory:')
  estimates = new Estimates(db)
  db.exec(`INSERT INTO projects (id, name, path, approval_level, created_at, opened_at) VALUES ('p', 'P', '/p', 'auto', 0, 0);
           INSERT INTO agents (id, project_id, adapter, role, created_at) VALUES ('a1', 'p', 'agy', 'Coder', 0), ('a2', 'p', 'agy', 'Writer', 0), ('a3', 'p', 'codex', 'Tester', 0);`)
})
afterEach(() => db.close())

/** A provider that reports what the test tells it to. */
function provider(id: string, reports: UsageLimit[][]): AgentAdapter {
  return { id, usage: async () => reports.shift() ?? [] } as unknown as AgentAdapter
}

async function task(id: string, agent: string, adapter: AgentAdapter, length = 10, from = now) {
  db.prepare("INSERT INTO sessions (id, agent_id, status, started_at, ended_at) VALUES (?, ?, 'finished', ?, ?)").run(id, agent, from, from + length)
  await estimates.read(adapter, id)
  await estimates.read(adapter, id)
  db.prepare('INSERT INTO usage_samples (adapter, session_id, input_tokens, output_tokens, created_at) VALUES (?,?,?,?,?)').run(adapter.id, id, 900, 100, from + length)
  now = from + length + 1
}

const weekly = (used: number, resetsAt = 5000): UsageLimit => ({ name: 'weekly', usedPercent: used, resetsAt })

it('learns what one task takes from the plan', async () => {
  const agy = provider('agy', [[weekly(10)], [weekly(12)], [weekly(12)], [weekly(16)], [weekly(16)], [weekly(19)]])
  await task('s1', 'a1', agy)
  await task('s2', 'a1', agy)
  await task('s3', 'a1', agy)
  expect(estimates.all()).toEqual({ agy: { tasks: 3, perTask: [{ name: 'weekly', percent: 3 }], tokens: 1000 } })
})

it('leaves out tasks that ran at the same time as another of the same kind, or across a reset', async () => {
  const agy = provider('agy', [[weekly(10)], [weekly(20)], [weekly(10)], [weekly(20)], [weekly(90, 1)], [weekly(2, 9)]])
  await task('s1', 'a1', agy, 100, 0)
  await task('s2', 'a2', agy, 100, 50)
  await task('s3', 'a1', agy, 10, 500)
  const codex = provider('codex', [[weekly(1)], [weekly(2)]])
  await task('s4', 'a3', codex, 100, 0)
  expect(estimates.all()).toEqual({
    agy: { tasks: 0, perTask: [], tokens: 1000 },
    codex: { tasks: 1, perTask: [{ name: 'weekly', percent: 1 }], tokens: 1000 }
  })
})

it('has nothing to say before the first task', () => {
  expect(estimates.all()).toEqual({})
})
