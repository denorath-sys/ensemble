import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agent, db, git, hand, idle, project, restart, runner, said, start, statuses, task, team, tool, until } from './team'

it('has one manager at most, and tells it how to manage', async () => {
  expect(() => runner.addAgent({ projectId: project.id, adapter: 'codex', role: 'Boss', manager: true })).toThrow(/already has a manager/)
  await start('Manager', 'ECHO')
  await idle()
  expect(said('Manager')).toContain('You are the manager of this team.')
  expect(readFileSync(join(project.path, 'AGENTS.md'), 'utf8')).toContain('- Manager (OpenCode): splits up requests')
  expect(task('ECHO').status).toBe('done') // Nothing was handed out, so there is nothing to check.
  await runner.removeAgent(agent('Manager').id)
  runner.addAgent({ projectId: project.id, adapter: 'codex', role: 'Boss', manager: true })
})

it('hands the parts out in order, then lets the manager check, fix and finish', async () => {
  // The Coder's message makes the stand-in manager hand off a fix when it checks the result.
  // Spelled so that the manager does not echo its first task, only what it is told at the check.
  const fix = tool('post_message', { to: 'Manager', text: `ECHO\n${hand('Coder', 'Fix the page', 'NOTHING')}` }).replace('ECHO', '\\u0045CHO')
  await start('Manager', 'Make a game',
    hand('Coder', 'Page', `Make it\n${fix}`), hand('Tester', 'Test', 'Test it', ['page']), hand('Tester', 'X', 'X', ['Nope']))
  await until(() => expect(task('Test')).toMatchObject({ waitsFor: 'previous', after: 'Page', from: 'Manager', requestId: task('Make a game').id }))
  await until(() => expect(task('Make a game')).toMatchObject({ status: 'in_review', waitsFor: 'team' }))
  expect(task('Test').status).toBe('todo')
  await until(() => expect(task('Fix the page')).toBeDefined())
  await idle()
  expect(statuses()).toEqual({ 'Make a game': 'done', Page: 'done', Test: 'done', 'Fix the page': 'done' })
  // The last run of the manager saw everything that was done.
  const runs = db.prepare("SELECT count(*) AS n FROM sessions s JOIN agents a ON a.id = s.agent_id WHERE a.role = 'Manager'").get()
  expect(runs).toEqual({ n: 3 })
  const told = db.prepare(`SELECT group_concat(json_extract(payload, '$.text'), '') AS text FROM events WHERE type = 'text'`).get() as { text: string }
  expect(told.text).toContain('Your team is done with the tasks you handed out')
  expect(told.text).toContain('- Page (Coder, done): Nothing to change.')
  expect(told.text).toContain('There is no task “Nope” in this request.')
})

it('tells the manager when a part failed, and drops what depended on it', async () => {
  await start('Manager', 'Make a game', hand('Coder', 'Page', 'FAIL'), hand('Tester', 'Test', 'Test it', ['Page']))
  await until(() => expect(task('Page')?.status).toBe('blocked'))
  await idle()
  expect(statuses()).toEqual({ 'Make a game': 'done', Page: 'blocked', Test: 'cancelled' })
  expect(task('Test').result).toMatch(/not finished/)
})

it('stops a part that goes quiet, and tells the manager', async () => {
  await restart({ quietLimit: 1500 })
  await start('Manager', 'NOTHING', hand('Coder', 'Page', 'SLOW'))
  await until(() => expect(task('Page')?.status).toBe('blocked'))
  await idle()
  expect(task('Page').result).toMatch(/no sign of life/)
  expect(task('NOTHING').status).toBe('done')
})

it('waits for the user when the user stopped a part', async () => {
  await start('Manager', 'Make a game', hand('Coder', 'Page', 'SLOW'))
  await until(() => expect(said('Coder') + agent('Coder').activity.length).not.toBe('0'))
  runner.stopTask(task('Page').id)
  await idle()
  expect(task('Make a game')).toMatchObject({ status: 'in_review', waitsFor: 'team' })
  expect(task('Page')).toMatchObject({ status: 'blocked', canContinue: true })
  runner.cancelTask(task('Page').id) // Now the manager can go on without it.
  await idle()
  expect(statuses()).toEqual({ 'Make a game': 'done', Page: 'cancelled' })
})

it('stops a whole request at once, and can pick it up again', async () => {
  await start('Manager', 'Make a game', hand('Coder', 'Page', 'SLOW'), hand('Tester', 'Test', 'Test it', ['Page']))
  await until(() => expect(task('Page')?.status).toBe('in_progress'))
  runner.stopTask(task('Make a game').id)
  await idle()
  expect(statuses()).toEqual({ 'Make a game': 'blocked', Page: 'blocked', Test: 'cancelled' })
  expect(task('Make a game').canContinue).toBe(true)
  await runner.continueTask(task('Make a game').id)
  await idle()
  expect(team().agents.every((a) => a.status !== 'working')).toBe(true)
})

it('combines the work of teammates that clash, without asking', async () => {
  vi.stubEnv('FAKE_RESOLVE', '1')
  // Both change README.md at the same time. The Coder's stand-in waits long enough for the other one.
  await start('Manager', 'NOTHING', hand('Coder', 'Readme', 'CONFLICT'))
  await until(() => expect(agent('Coder').activity.some((a) => a.event.type === 'tool')).toBe(true))
  writeFileSync(join(project.path, 'README.md'), 'my version\n')
  git('-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qam', 'mine')
  await idle()
  expect(task('Readme').status).toBe('done')
  expect(readFileSync(join(project.path, 'README.md'), 'utf8').replace(/\r\n/g, '\n')).toBe('both versions\n')
})

