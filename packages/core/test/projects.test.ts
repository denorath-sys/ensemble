import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, ProjectStore, type CreateProjectInput } from '../src'
import { folderName } from '../src/projects'

let dir: string
let db: DatabaseSync
let store: ProjectStore
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const input = (over: Partial<CreateProjectInput> = {}): CreateProjectInput => ({
  name: 'Space Game', goal: 'A small arcade game', parentDir: dir, approvalLevel: 'big_decisions', ...over
})

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-test-')))
  db = openDatabase(join(dir, 'test.db'))
  store = new ProjectStore(db)
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

describe('create', () => {
  it('makes a folder with history and a first checkpoint', async () => {
    const p = await store.create(input())
    expect(p.path).toBe(join(dir, 'Space Game'))
    expect(git(p.path, 'status', '--porcelain')).toBe('')
    expect(git(p.path, 'rev-parse', 'HEAD')).toBe(p.checkpoints[0]!.commitSha)
    expect(readFileSync(join(p.path, 'README.md'), 'utf8')).toContain('A small arcade game')
  })

  it('survives closing and reopening the database', async () => {
    const p = await store.create(input())
    db.close()
    db = openDatabase(join(dir, 'test.db'))
    store = new ProjectStore(db)
    expect(store.get(p.id)).toEqual(p)
  })

  it('refuses an existing folder and leaves it alone', async () => {
    mkdirSync(join(dir, 'Space Game'))
    writeFileSync(join(dir, 'Space Game', 'mine.txt'), 'x')
    await expect(store.create(input())).rejects.toThrow(/already a folder/)
    expect(readdirSync(join(dir, 'Space Game'))).toEqual(['mine.txt'])
    expect(store.list()).toEqual([])
  })

  it('refuses a place inside another repository', async () => {
    git(dir, 'init', '-q')
    await expect(store.create(input())).rejects.toThrow(/version history/)
    expect(existsSync(join(dir, 'Space Game'))).toBe(false)
  })

  it('rejects an empty name, a missing parent and an unknown level', async () => {
    await expect(store.create(input({ name: '  ' }))).rejects.toThrow(/name/)
    await expect(store.create(input({ parentDir: join(dir, 'nope') }))).rejects.toThrow(/could not be found/)
    await expect(store.create(input({ approvalLevel: 'x' as never }))).rejects.toThrow(/approval level/)
  })

  it('removes its folder when a later step fails', async () => {
    db.exec('DROP TABLE checkpoints')
    await expect(store.create(input())).rejects.toThrow()
    expect(existsSync(join(dir, 'Space Game'))).toBe(false)
  })
})

describe('folderName', () => {
  it('is safe on every system and keeps Turkish letters', () => {
    expect(folderName('Gölge: Oyunu?')).toBe('Gölge Oyunu')
    expect(folderName('../../etc')).toBe('etc')
    expect(folderName('con')).toBe('con project')
    expect(() => folderName('///')).toThrow()
  })
})

describe('openFolder', () => {
  const folder = (name = 'old') => {
    const path = join(dir, name)
    mkdirSync(path)
    writeFileSync(join(path, 'main.txt'), 'hello')
    return path
  }

  it('asks before starting history, then keeps secrets out of it', async () => {
    const path = folder()
    writeFileSync(join(path, '.env'), 'KEY=secret')
    expect(await store.openFolder({ path })).toEqual({ status: 'needs_init', path, name: 'old' })
    expect(existsSync(join(path, '.git'))).toBe(false)

    const r = await store.openFolder({ path, allowInit: true })
    expect(r.status).toBe('opened')
    expect(git(path, 'ls-files')).toBe('main.txt')
    expect(existsSync(join(path, '.env'))).toBe(true)
  })

  it('does not change a folder that already has history', async () => {
    const path = folder()
    git(path, 'init', '-q')
    git(path, 'add', '.')
    git(path, '-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qm', 'first')
    const head = git(path, 'rev-parse', 'HEAD')
    writeFileSync(join(path, 'draft.txt'), 'not committed')

    const r = await store.openFolder({ path })
    expect(r.status === 'opened' && r.project.checkpoints[0]!.commitSha).toBe(head)
    expect(git(path, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(path, 'status', '--porcelain')).toBe('?? draft.txt')
  })

  it('opens the same folder twice as one project', async () => {
    const p = await store.create(input())
    const r = await store.openFolder({ path: p.path })
    expect(r.status === 'opened' && r.project.id).toBe(p.id)
    expect(store.list()).toHaveLength(1)
  })

  it('refuses the home folder and a subfolder of a repository', async () => {
    await expect(store.openFolder({ path: homedir() })).rejects.toThrow(/too broad/)
    const p = await store.create(input())
    mkdirSync(join(p.path, 'sub'))
    await expect(store.openFolder({ path: join(p.path, 'sub') })).rejects.toThrow(/is part of/)
  })
})

describe('list, update, forget', () => {
  it('orders by last opened and flags a deleted folder', async () => {
    const a = await store.create(input({ name: 'A' }))
    const b = await store.create(input({ name: 'B' }))
    db.prepare('UPDATE projects SET opened_at = 1').run()
    store.open(a.id)
    expect(store.list().map((p) => p.name)).toEqual(['A', 'B'])
    rmSync(b.path, { recursive: true })
    expect(store.list().map((p) => p.missing)).toEqual([false, true])
  })

  it('changes goal and approval level', async () => {
    const p = await store.create(input())
    const u = store.update(p.id, { approvalLevel: 'auto' })
    expect([u.approvalLevel, u.goal]).toEqual(['auto', 'A small arcade game'])
  })

  it('forgets a project without deleting the folder', async () => {
    const p = await store.create(input())
    store.forget(p.id)
    expect(store.list()).toEqual([])
    expect(existsSync(join(p.path, 'README.md'))).toBe(true)
  })
})
