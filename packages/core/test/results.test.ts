import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openDatabase, ProjectStore, Results, type ProjectDetail } from '../src'

let dir: string
let db: DatabaseSync
let projects: ProjectStore
let project: ProjectDetail
let results: Results
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project.path, encoding: 'utf8' }).trim()
const put = (file: string, text: string | Buffer) => { mkdirSync(join(project.path, file, '..'), { recursive: true }); writeFileSync(join(project.path, file), text) }
/** As if a task's work was merged. */
function deliver(taskId: string, parentId: string | null, change: () => void): void {
  db.prepare("INSERT OR IGNORE INTO agents (id, project_id, adapter, role, worktree_path, created_at) VALUES ('a', ?, 'x', 'Coder', '', 0)").run(project.id)
  db.prepare("INSERT OR IGNORE INTO tasks (id, project_id, title, description, status, assignee_id, branch, parent_id, created_at, updated_at) VALUES (?,?,'t','','done','a','b',?,0,0)").run(taskId, project.id, parentId)
  git('checkout', '-q', '-b', 'work')
  change()
  git('add', '-A')
  git('commit', '-q', '-m', 'work')
  git('checkout', '-q', 'main')
  git('merge', '-q', '--no-ff', '-m', taskId, 'work')
  git('branch', '-q', '-D', 'work')
  projects.addCheckpoint(project.id, git('rev-parse', 'HEAD'), taskId, { taskId, agentId: 'a' })
}

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-results-')))
  db = openDatabase(join(dir, 'test.db'))
  projects = new ProjectStore(db)
  project = await projects.create({ name: 'Site', goal: '', parentDir: dir, approvalLevel: 'auto' })
  results = new Results(db, projects)
})
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }) })

it('lists what a request and its parts changed, with the rest of the project after it', async () => {
  deliver('other', null, () => { put('old.txt', 'one\n'); put('gone.txt', 'x\n') })
  deliver('main', null, () => { put('index.html', '<h1>Hi</h1>\n'); put('draft.txt', 'x') })
  deliver('part', 'main', () => { put('art/sun picture.png', Buffer.from([0, 1])); put('old.txt', 'one\ntwo\n'); rmSync(join(project.path, 'gone.txt')); rmSync(join(project.path, 'draft.txt')) })
  put('mine.mp3', 'not saved yet')
  expect((await results.of(project.id, 'main')).files).toEqual([
    { path: 'gone.txt', kind: 'text', change: 'removed' },
    { path: 'index.html', kind: 'page', change: 'made' },
    { path: 'old.txt', kind: 'text', change: 'changed' },
    { path: 'art/sun picture.png', kind: 'image', change: 'made' },
    { path: 'mine.mp3', kind: 'sound', change: null },
    { path: 'README.md', kind: 'text', change: null }
  ])
  expect((await results.of(project.id, null)).files.every((f) => f.change === null)).toBe(true)
  const diff = await results.diff(project.id, 'main', 'old.txt')
  expect(diff).toContain('\n one\n+two')
  expect(await results.diff(project.id, 'main', 'README.md')).toBe('')
})

it('never shows hidden files, secrets, or anything outside the project', async () => {
  put('.env', 'KEY=1')
  put('certs/server.pem', 'secret')
  put('page/index.html', 'x')
  writeFileSync(join(dir, 'outside.txt'), 'private')
  expect(results.find(project.id, 'page/index.html')).toBe(join(project.path, 'page', 'index.html'))
  expect(results.find(project.id, '/page/')).toBe(join(project.path, 'page'))
  expect(results.find(project.id, '/')).toBe(project.path) // A page's address without a file name.
  for (const file of ['.env', '.git/config', '.gitignore', 'certs/server.pem', '../outside.txt', 'page/../../outside.txt', 'page\\..\\..\\outside.txt', 'nothing.txt', 'page/../.env']) {
    expect(results.find(project.id, file), file).toBeNull()
  }
  if (process.platform !== 'win32') {
    symlinkSync(join(dir, 'outside.txt'), join(project.path, 'link.txt'))
    symlinkSync(join(project.path, '.env'), join(project.path, 'env.txt'))
    expect(results.find(project.id, 'link.txt')).toBeNull()
    expect(results.find(project.id, 'env.txt')).toBeNull()
  }
  await expect(results.text(project.id, '.env')).rejects.toThrow('no longer in the project')
  await expect(results.diff(project.id, 'x', '.env')).rejects.toThrow('cannot be shown')
  expect((await results.of(project.id, null)).files.map((f) => f.path)).not.toContain('.gitignore')
})

it('reads text, and says so when a file is something else', async () => {
  put('a.txt', 'Merhaba dünya')
  put('b.bin', Buffer.from([1, 0, 2]))
  put('c.txt', 'x'.repeat(400_001))
  expect(await results.text(project.id, 'a.txt')).toBe('Merhaba dünya')
  expect(await results.text(project.id, 'b.bin')).toBeNull()
  expect(await results.text(project.id, 'c.txt')).toBeNull()
})
