// Plain data types shared with the UI. No Node imports here.
import type { AgentEvent } from '@ensemble/adapters/types'

export const APPROVAL_LEVELS = ['auto', 'big_decisions', 'every_step'] as const
export type ApprovalLevel = (typeof APPROVAL_LEVELS)[number]

export interface Project {
  id: string
  name: string
  goal: string
  path: string
  approvalLevel: ApprovalLevel
  createdAt: number
  openedAt: number
}

export interface ProjectSummary extends Project {
  /** The folder was moved or deleted outside Ensemble. */
  missing: boolean
}

export interface Checkpoint {
  id: string
  projectId: string
  commitSha: string
  label: string
  createdAt: number
}

export interface ProjectDetail extends ProjectSummary {
  checkpoints: Checkpoint[]
}

export interface CreateProjectInput {
  name: string
  goal: string
  /** Folder that will contain the new project folder. */
  parentDir: string
  approvalLevel: ApprovalLevel
}

export interface OpenFolderInput {
  path: string
  /** Set once the user agreed to start version history in this folder. */
  allowInit?: boolean
}

export type OpenFolderResult =
  | { status: 'opened'; project: ProjectDetail }
  | { status: 'needs_init'; path: string; name: string }

export type AgentStatus = 'idle' | 'working' | 'waiting' | 'stopped' | 'error'
export type TaskStatus = 'todo' | 'in_progress' | 'in_review' | 'done' | 'blocked' | 'cancelled'

export interface Activity {
  id: number
  at: number
  event: AgentEvent
}

export interface AgentCard {
  id: string
  adapter: string
  role: string
  /** Splits up requests, hands the parts out, and checks the result. One per team at most. */
  isManager: boolean
  status: AgentStatus
  /** Latest run, oldest entry first. */
  activity: Activity[]
}

/** The largest file the user can attach, in bytes. */
export const ATTACHMENT_LIMIT = 25 * 1024 * 1024

/** A picture or file the user gave along with a task or a message. */
export interface Attachment {
  id: string
  name: string
  kind: 'image' | 'file'
  /** In bytes. */
  size: number
}

export type FileKind = 'page' | 'image' | 'sound' | 'video' | 'text'

export interface ResultFile {
  /** From the project folder, with / between the parts. */
  path: string
  kind: FileKind
  /** What the request did to it. Null when it was not touched. */
  change: 'made' | 'changed' | 'removed' | null
}

export interface ProjectResult {
  /** What the request touched comes first, then the rest. */
  files: ResultFile[]
}

export interface AddAgentInput {
  projectId: string
  adapter: string
  role: string
  manager?: boolean
}

export interface Task {
  id: string
  agentId: string
  /** The role of the agent that has the task. */
  agentRole: string
  title: string
  /** What the user or the handing agent asked for, in full. */
  description: string
  status: TaskStatus
  /** The agent's closing message, or why the task stopped. */
  result: string | null
  /** The agent can pick up where it stopped, or start again. */
  canContinue: boolean
  /** The role of the agent that handed this task on. Null when the user gave it. */
  from: string | null
  /** The user's request this task belongs to. Its own id when the user gave it. */
  requestId: string
  /** What a task waits for: one before it, the user's OK or answer, a free agent, or the rest of the team. */
  waitsFor: 'previous' | 'user' | 'answer' | 'agent' | 'team' | null
  /** The title of another task that must be done first. */
  after: string | null
  createdAt: number
  attachments: Attachment[]
  /** Its work is in the project folder. */
  delivered: boolean
}

/** Something an agent wants the user to decide. */
/** A tool that bills per use, such as ElevenLabs, as the user sees it. */
export interface ConnectorView {
  id: string
  name: string
  about: string
  /** What it costs. Shown wherever it can be used. */
  cost: string
  keyUrl: string
  /** Signing in with the user's account at the service, where it has that. */
  account: { available: boolean; signedIn: boolean; signingIn: boolean } | null
  /** How it is connected now. The account comes first; a key is the backup. */
  way: 'account' | 'key' | null
  /** A program the key way needs that is not on this computer. */
  program: { name: string; url: string; canInstall: boolean } | null
  /** False where the computer has no safe store for keys. */
  canSaveKeys: boolean
  hasKey: boolean
  /** The user approves each paid use. */
  ask: boolean
  tools: { name: string; paid: boolean }[]
  starting: boolean
  problem: string | null
}

/** What one task took from a plan, learned from the tasks before. */
export interface Estimate {
  /** How many tasks it was learned from. */
  tasks: number
  /** Per limit the provider reports, in percent of that limit. */
  perTask: { name: string; percent: number }[]
  /** Tokens per task, where the agent reports them. */
  tokens: number | null
}

export interface Question {
  id: string
  taskId: string
  agentRole: string
  text: string
  options: string[]
  createdAt: number
  /** Set when an agent wants to use a tool that bills per use: what it costs. */
  cost: string | null
}

/** One agent telling another something. */
export interface Message {
  id: number
  /** Null means the user. */
  from: string | null
  /** Null means everyone. */
  to: string | null
  text: string
  createdAt: number
}

export interface Team {
  agents: AgentCard[]
  tasks: Task[]
  /** Not answered yet, oldest first. */
  questions: Question[]
  /** The latest ones, oldest first. */
  messages: Message[]
}

export interface StartTaskInput {
  agentId: string
  prompt: string
  /** Set once the user agreed to save their own changes as a checkpoint first. */
  saveChanges?: boolean
  /** Ids of files that were added before. */
  attachments?: string[]
}

export type StartTaskResult = { status: 'started' } | { status: 'needs_save' }

export interface ChatSummary {
  id: string
  title: string
  /** Null for a chat of its own, outside any project. */
  projectId: string | null
  updatedAt: number
  /** An agent is answering. */
  working: boolean
}

export type ChatMessageStatus = 'done' | 'working' | 'failed' | 'stopped'

export interface ChatMessage {
  id: number
  /** Null means the user. */
  adapter: string | null
  /** For an answer: the user's message it answers. */
  replyTo: number | null
  text: string
  /** What the agent is doing while it answers, such as “Reading README.md”. */
  step: string | null
  status: ChatMessageStatus
  createdAt: number
  attachments: Attachment[]
}

export interface Chat extends ChatSummary {
  /** Who the next message goes to: one agent, or several to compare their answers. */
  with: string[]
  /** Oldest first. */
  messages: ChatMessage[]
}

export interface NewChatInput {
  /** Talk about this project, reading its folder. Without it the chat gets an empty folder of its own. */
  projectId?: string
  with: string[]
}

export interface SendChatInput {
  chatId: string
  text: string
  /** Who answers. Saved as the chat's choice for the next message too. */
  with: string[]
  /** Ids of files that were added before. */
  attachments?: string[]
}

/** An error whose message is written for the user. */
export class UserError extends Error {
  override name = 'UserError'
}
