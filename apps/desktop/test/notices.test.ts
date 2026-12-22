import type { Chat, Question, Task, Team } from '@ensemble/core/types'
import { beforeEach, expect, it } from 'vitest'
import { Notices, type Notice } from '../src/main/notices'

const project = { id: 'p', name: 'Harbour' }
const task = (id: string, more: Partial<Task> = {}): Task => ({
  id, requestId: id, agentId: 'a', agentRole: 'Coder', title: `Task ${id}`, description: '', status: 'in_progress', result: null,
  canContinue: false, from: null, waitsFor: null, after: null, createdAt: 0, attachments: [], delivered: false, ...more
})
const team = (tasks: Task[], questions: Question[] = []): Team => ({ agents: [], messages: [], tasks, questions })
const question: Question = { id: 'q', taskId: '1', agentRole: 'Coder', text: 'Blue or green?', options: [], createdAt: 0, cost: null }

let told: Notice[]
let notices: Notices
beforeEach(() => { told = []; notices = new Notices((n) => told.push(n)) })
const bodies = () => told.map((n) => n.body)

it('tells once when a request is done, and nothing about old news', () => {
  notices.project(project, team([task('old', { status: 'done' }), task('1')]))
  expect(told).toEqual([])
  const after = team([task('old', { status: 'done' }), task('1', { status: 'done' })])
  notices.project(project, after)
  notices.project(project, after)
  expect(told).toEqual([{ title: 'Harbour', body: 'Done: Task 1', place: { projectId: 'p' } }])
})

it('tells about questions, work that is stuck and steps that need an OK, but not about parts of a request', () => {
  notices.project(project, team([task('1')]))
  notices.project(project, team([task('1', { status: 'blocked', waitsFor: 'answer' })], [question]))
  notices.project(project, team([task('1'), task('2', { requestId: '1', status: 'done' })]))
  notices.project(project, team([task('1', { status: 'blocked', result: 'Limit reached' }), task('2', { requestId: '1', status: 'done' })]))
  notices.project(project, team([task('1'), task('3', { requestId: '1', status: 'todo', waitsFor: 'user' })]))
  expect(bodies()).toEqual(['The Coder has a question: Blue or green?', 'Not finished: Task 1', '“Task 3” waits for your OK.'])
})

it('stays quiet when the user stopped the work', () => {
  notices.project(project, team([task('1')]))
  notices.project(project, team([task('1', { status: 'blocked', result: 'Stopped.' })]))
  expect(told).toEqual([])
})

it('tells when an answer in a chat is there, once for all who were asked', () => {
  const message = (id: number, adapter: string | null, status: Chat['messages'][number]['status'], text = 'x') =>
    ({ id, adapter, replyTo: adapter ? 1 : null, text, step: null, status, createdAt: 0, attachments: [] })
  const chat = (working: boolean, ...messages: Chat['messages']): Chat => ({ id: 'c', title: 'Names', projectId: null, updatedAt: 0, working, with: [], messages })
  const name = (id: string) => id.toUpperCase()
  notices.chat(chat(true, message(1, null, 'done'), message(2, 'a', 'working'), message(3, 'b', 'working')), 'Names', name)
  notices.chat(chat(true, message(1, null, 'done'), message(2, 'a', 'done'), message(3, 'b', 'working')), 'Names', name)
  expect(told).toEqual([])
  notices.chat(chat(false, message(1, null, 'done'), message(2, 'a', 'done'), message(3, 'b', 'done')), 'Names', name)
  notices.chat(chat(false, message(1, null, 'done'), message(2, 'a', 'done'), message(3, 'b', 'done')), 'Names', name)
  expect(told).toEqual([{ title: 'Names', body: '2 answers are ready.', place: { chatId: 'c' } }])
  const next = { ...message(5, 'a', 'done', `A long\n\n${'answer '.repeat(50)}`), replyTo: 4 }
  notices.chat(chat(false, message(4, null, 'done'), next), 'Names', name)
  expect(told[1]!.body).toMatch(/^A: A long answer answer .*…$/)
  expect(told[1]!.body.length).toBeLessThanOrEqual(160)
})
