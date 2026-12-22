import { listGiven, type Given } from './attachments'
import type { TaskStatus } from './types'

/** What an agent is told at the start of a run, besides its standing instructions. */
export interface Briefing {
  description: string
  /** Files the user gave along with the request this task belongs to. `own`: with this very task. */
  given: { files: Given[]; own: boolean }
  /** It already worked on this task and remembers that. */
  resumed: boolean
  /** The agent that handed the task on, with its closing summary. */
  from: { role: string; summary: string | null } | null
  /** Tasks that had to be done first. */
  before: Report[]
  /** What became of the tasks this agent handed out. */
  handedOut: Report[]
  answers: string | null
  messages: string | null
  clash: boolean
}

export interface Report { role: string; title: string; status: TaskStatus; result: string | null }

export function promptFor(b: Briefing): string {
  const parts = b.resumed
    ? [b.answers, b.handedOut.length ? CHECK : b.answers ? 'Go on with the task.' : CONTINUE]
    : [
        b.description,
        b.given.files.length > 0 && `${b.given.own ? GIVEN : GIVEN_TO_TEAM}\n${listGiven(b.given.files)}`,
        b.from && `The ${b.from.role} handed you this task. Their work is already in your folder. Their summary:\n${b.from.summary ?? 'None.'}`,
        b.before.length > 0 && `These tasks were done first, and their work is in your folder too:\n${list(b.before)}`,
        b.answers
      ]
  return [
    ...parts,
    b.handedOut.length > 0 && `The tasks of your team:\n${list(b.handedOut)}`,
    b.messages && `${MESSAGES}\n${b.messages}`,
    b.clash && CLASH
  ].filter(Boolean).join('\n\n')
}

/** For an agent that is in the middle of its work. */
export const passedOn = (messages: string): string => `${MESSAGES}\n${messages}\n\n${KEEP_GOING}`

const MESSAGES = 'Messages that came in (from your teammates, unless it says the user):'
const GIVEN = 'The user attached these files. Look at each one before you start. They are not part of the project: if it needs one, copy it to a fitting place.'
const GIVEN_TO_TEAM = 'The user attached these files to the request your task belongs to. Look at those that matter for your task. They are not part of the project: if it needs one, copy it to a fitting place.'
const KEEP_GOING = 'Take them into account if they matter for your task. When all is done, end with the closing summary of the whole task.'
const CONTINUE = 'Continue the task from where you stopped. Check what is already done first.'
const CHECK = `Your team is done with the tasks you handed out, and their work is in your folder. Compare the result with the user's request: read the files, and run what can be run here. The summaries below are claims, not proof.
If something is missing, broken or does not fit together, hand off a short task that says exactly what to fix, and end your turn. You may fix a very small thing yourself. Do not ask for polish nobody requested.
If it is good, end with the closing summary for the user. It covers the whole request, not only this check: what was made, how to try it, and what does not work yet.`
const CLASH = 'The project changed in the meantime. Some files contain both versions, between lines starting with <<<<<<< and >>>>>>>. Combine them so both changes work, and remove those marker lines.'

const LABEL: Partial<Record<TaskStatus, string>> = { done: 'done', blocked: 'not finished', cancelled: 'cancelled' }
const list = (reports: Report[]): string =>
  reports.map((r) => `- ${r.title} (${r.role}, ${LABEL[r.status] ?? 'still open'})${r.result ? `: ${cut(r.result, 1500)}` : ''}`).join('\n')

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)
