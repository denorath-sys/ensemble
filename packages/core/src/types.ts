// Plain data types shared with the UI. No Node imports here.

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

/** An error whose message is written for the user. */
export class UserError extends Error {
  override name = 'UserError'
}
