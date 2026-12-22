import type { Chat, ProjectSummary, Team } from '@ensemble/core/types'
import type { Place } from '../api'

export interface Notice { title: string; body: string; place: Place }

/**
 * Finds out what the user wants to hear about when they are not looking: work that is done or
 * stuck, questions, and answers. Each thing is told once. What was there at first sight is old news.
 */
export class Notices {
  private readonly seen = new Map<string, Set<string>>()
  private readonly tell: (notice: Notice) => void

  constructor(tell: (notice: Notice) => void) {
    this.tell = tell
  }

  project(project: Pick<ProjectSummary, 'id' | 'name'>, team: Team): void {
    const place: Place = { projectId: project.id }
    const items = new Map<string, string>()
    for (const q of team.questions) items.set(`question ${q.id}`, `The ${q.agentRole} has a question: ${q.text}`)
    for (const t of team.tasks) {
      if (t.waitsFor === 'user') items.set(`ok ${t.id}`, `“${t.title}” waits for your OK.`)
      else if (t.id !== t.requestId || t.waitsFor) continue
      else if (t.status === 'done') items.set(`done ${t.id}`, `Done: ${t.title}`)
      else if (t.status === 'blocked' && t.result !== 'Stopped.') items.set(`stuck ${t.id}`, `Not finished: ${t.title}`)
    }
    this.compare(project.id, project.name, place, items)
  }

  chat(chat: Chat, title: string, nameOf: (adapter: string) => string): void {
    const question = chat.messages.findLast((m) => !m.adapter)
    const answers = chat.messages.filter((m) => question && m.replyTo === question.id && (m.status === 'done' || m.status === 'failed'))
    const items = new Map<string, string>()
    if (!chat.working && question && answers.length) {
      const [first] = answers
      items.set(`answer ${question.id}`, answers.length > 1 ? `${answers.length} answers are ready.` : `${nameOf(first!.adapter!)}: ${first!.text}`)
    }
    this.compare(chat.id, title, chat.projectId ? { projectId: chat.projectId } : { chatId: chat.id }, items)
  }

  private compare(id: string, title: string, place: Place, items: Map<string, string>): void {
    const before = this.seen.get(id)
    this.seen.set(id, new Set(items.keys()))
    if (!before) return
    for (const [key, body] of items) if (!before.has(key)) this.tell({ title, body: short(body), place })
  }
}

const short = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > 160 ? `${flat.slice(0, 159).trimEnd()}…` : flat
}
