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
  status: AgentStatus
  /** Latest run, oldest entry first. */
  activity: Activity[]
}

export interface AddAgentInput {
  projectId: string
  adapter: string
  role: string
}

export interface Task {
  id: string
  agentId: string
  /** The role of the agent that has the task. */
  agentRole: string
  title: string
  status: TaskStatus
  /** The agent's closing message, or why the task stopped. */
  result: string | null
  /** The agent can pick up where it stopped. */
  canContinue: boolean
  createdAt: number
}

export interface Team {
  agents: AgentCard[]
  tasks: Task[]
}

export interface StartTaskInput {
  agentId: string
  prompt: string
  /** Set once the user agreed to save their own changes as a checkpoint first. */
  saveChanges?: boolean
}

export type StartTaskResult = { status: 'started' } | { status: 'needs_save' }

/** An error whose message is written for the user. */
export class UserError extends Error {
  override name = 'UserError'
}
