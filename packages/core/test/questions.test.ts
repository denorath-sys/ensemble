import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agent, ask, db, git, hand, idle, level, project, projects, restart, runner, said, start, statuses, task, team, until } from './team'

it('asks the user, keeps the work aside, and goes on with the answer', async () => {
  await start('Manager', 'Make a game', ask('Which colour?', ['Red', 'Blue']), ask('Which colour?'), hand('Coder', 'Page', 'NOTHING'))
  await idle()
  expect(team().questions).toMatchObject([{ text: 'Which colour?', options: ['Red', 'Blue'], agentRole: 'Manager', taskId: task('Make a game').id }])
  expect(agent('Manager').status).toBe('waiting')
  expect(task('Make a game')).toMatchObject({ status: 'blocked', waitsFor: 'answer', canContinue: false })
  expect(task('Page')).toMatchObject({ status: 'todo', waitsFor: 'previous' })
  expect(existsSync(join(project.path, 'opencode.txt'))).toBe(false)

  const { id } = team().questions[0]!
  await expect(runner.answerQuestion(id, ' ')).rejects.toThrow(/Write an answer/)
  await runner.answerQuestion(id, 'ECHO Blue')
  await expect(runner.answerQuestion(id, 'Red')).rejects.toThrow(/already answered/)
  await until(() => expect(said('Manager')).toContain('You asked: Which colour?\nThe user answered: ECHO Blue\n\nGo on with the task.'))
  await idle()
  expect(team().questions).toEqual([])
  expect(statuses()).toEqual({ 'Make a game': 'done', Page: 'done' })
  expect(existsSync(join(project.path, 'opencode.txt'))).toBe(true)
})

it('goes on at once when the answer comes while the agent still works', async () => {
  vi.stubEnv('FAKE_WORK_MS', '500')
  await start('Manager', 'Make a game', ask('Which colour?'))
  await until(() => expect(team().questions).toHaveLength(1))
  await runner.answerQuestion(team().questions[0]!.id, 'ECHO Blue')
  await idle()
  expect(task('Make a game').status).toBe('done')
  expect(said('Manager')).toContain('The user answered: ECHO Blue')
})

it('keeps questions over a restart, and starts an answered task when its agent is free', async () => {
  await start('Coder', 'NOTHING', ask('Which colour?'))
  await idle()
  await restart()
  expect(task('NOTHING').waitsFor).toBe('answer')
  await start('Coder', 'SLOW')
  await runner.answerQuestion(team().questions[0]!.id, 'NOTHING') // The Coder is busy.
  expect(task('NOTHING').status).toBe('blocked')
  runner.stopTask(task('SLOW').id)
  await idle()
  expect(statuses()).toEqual({ NOTHING: 'done', SLOW: 'blocked' })
})

it('asks nothing at the level “fully automatic”', async () => {
  level('auto')
  await start('Manager', 'ECHO', ask('Which colour?'))
  await idle()
  expect(said('Manager')).toContain('Nobody can answer questions')
  expect(said('Manager')).toMatch(/ask_user.*(not found|disabled)/i)
  expect(team().questions).toEqual([])
  expect(task('ECHO').status).toBe('done')
})

it('at “every step” waits for the user before each part, and checks by itself afterwards', async () => {
  level('every_step')
  await start('Manager', 'Make a game', hand('Coder', 'Page', 'NOTHING'), hand('Tester', 'Test', 'Test it', ['Page']))
  await idle()
  expect([task('Page').waitsFor, task('Test').waitsFor]).toEqual(['user', 'previous'])
  await runner.continueTask(task('Page').id)
  await idle()
  expect(task('Test').waitsFor).toBe('user')
  await runner.continueTask(task('Test').id)
  await idle()
  expect(task('Make a game').status).toBe('done')
})

it('starts no check by itself after a restart', async () => {
  level('every_step')
  await start('Manager', 'Make a game', hand('Coder', 'Page', 'NOTHING'))
  await idle()
  db.prepare("UPDATE tasks SET status = 'done' WHERE title = 'Page'").run() // As if the app closed right after it.
  await restart()
  runner.startWaiting()
  expect(runner.busy).toBe(false)
  expect(task('Make a game')).toMatchObject({ status: 'in_review', waitsFor: 'user', canContinue: true })
  await runner.continueTask(task('Make a game').id)
  await idle()
  expect(task('Make a game').status).toBe('done')
})

it('goes back to a checkpoint, and forward again, without losing anything', async () => {
  const ids = () => projects.get(project.id).checkpoints.map((c) => [c.label, c.id] as const)
  const back = (label: string) => runner.goBack(project.id, ids().find(([l]) => l === label)![1])
  await start('Coder', 'Make a page')
  await expect(back('Project created')).rejects.toThrow(/Stop the running tasks/)
  await idle()
  await expect(back('Make a page')).rejects.toThrow(/already looks like that/)
  writeFileSync(join(project.path, 'mine.txt'), 'mine')
  await back('Project created')
  expect(existsSync(join(project.path, 'index.html'))).toBe(false)
  expect(existsSync(join(project.path, 'mine.txt'))).toBe(false)
  expect(git('status', '--porcelain')).toBe('')
  expect(ids().map(([l]) => l)).toEqual(['Back to “Project created”', 'Your changes', 'Make a page', 'Project created'])
  expect(team().messages.at(-1)).toMatchObject({ from: null, to: null, text: expect.stringContaining('“Project created”') })

  await back('Your changes')
  expect(readFileSync(join(project.path, 'mine.txt'), 'utf8')).toBe('mine')
  expect(existsSync(join(project.path, 'index.html'))).toBe(true)
  await start('Coder', 'NOTHING')
  await idle()
  expect(task('NOTHING').status).toBe('done')
})

it('never replaces a file that git ignores', async () => {
  writeFileSync(join(project.path, 'notes.txt'), 'old')
  git('add', '-A')
  git('-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qm', 'notes')
  await start('Coder', 'Make a page')
  await idle()
  git('rm', '-q', '--cached', 'notes.txt')
  writeFileSync(join(project.path, '.git/info/exclude'), 'notes.txt\n')
  git('-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qm', 'untrack')
  writeFileSync(join(project.path, 'notes.txt'), 'precious')
  const page = projects.get(project.id).checkpoints.find((c) => c.label === 'Make a page')!
  await expect(runner.goBack(project.id, page.id)).rejects.toThrow(/“notes.txt” is in the way/)
  expect(readFileSync(join(project.path, 'notes.txt'), 'utf8')).toBe('precious')
})
