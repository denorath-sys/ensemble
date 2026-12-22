import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openDatabase } from '../src'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ensemble-db-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }))

it('creates every planned table', () => {
  const db = openDatabase(join(dir, 'a.db'))
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
  expect(names.map((r) => r.name)).toEqual([
    'agents', 'approvals', 'attachments', 'chat_agents', 'chat_messages', 'chats', 'checkpoints', 'connectors', 'events', 'messages', 'projects', 'sessions', 'settings', 'tasks', 'usage_samples'
  ])
  db.close()
})

it('enforces links, one manager, and no cross-project assignment', () => {
  const db = openDatabase(join(dir, 'a.db'))
  const project = db.prepare("INSERT INTO projects VALUES (?, 'p', '', ?, 'auto', 1, 1)")
  project.run('p1', '/1'); project.run('p2', '/2')
  const agent = db.prepare("INSERT INTO agents (id, project_id, adapter, role, is_manager, created_at) VALUES (?,?,'fake','r',?,1)")
  agent.run('a1', 'p1', 1); agent.run('a2', 'p2', 0)
  expect(() => agent.run('a3', 'p1', 1)).toThrow(/UNIQUE/)
  const task = db.prepare("INSERT INTO tasks (id, project_id, title, assignee_id, created_at, updated_at) VALUES (?, 'p1', 't', ?, 1, 1)")
  task.run('t1', 'a1'); task.run('t2', null)
  expect(() => task.run('t3', 'a2')).toThrow(/FOREIGN KEY/)
  db.prepare("DELETE FROM projects WHERE id = 'p1'").run()
  expect(db.prepare('SELECT count(*) AS n FROM tasks').get()).toMatchObject({ n: 0 })
  db.close()
})

it('refuses data from a newer version', () => {
  const file = join(dir, 'a.db')
  const db = openDatabase(file)
  db.exec('PRAGMA user_version = 999')
  db.close()
  expect(() => openDatabase(file)).toThrow(/newer version/)
})
