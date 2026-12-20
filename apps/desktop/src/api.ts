import type {
  ApprovalLevel, CreateProjectInput, OpenFolderInput, OpenFolderResult, ProjectDetail, ProjectSummary
} from '@ensemble/core/types'

/** Everything the window may ask the app to do. */
export interface EnsembleApi {
  listProjects(): Promise<ProjectSummary[]>
  openProject(id: string): Promise<ProjectDetail>
  createProject(input: CreateProjectInput): Promise<ProjectDetail>
  openFolder(input: OpenFolderInput): Promise<OpenFolderResult>
  updateProject(id: string, change: { goal?: string; approvalLevel?: ApprovalLevel }): Promise<ProjectDetail>
  forgetProject(id: string): Promise<void>
  revealProject(id: string): Promise<void>
  defaultParentDir(): Promise<string>
  chooseFolder(title: string): Promise<string | null>
}

export const API_METHODS = [
  'listProjects', 'openProject', 'createProject', 'openFolder', 'updateProject',
  'forgetProject', 'revealProject', 'defaultParentDir', 'chooseFolder'
] as const satisfies readonly (keyof EnsembleApi)[]

/** Electron rewrites thrown errors, so results cross the bridge in an envelope. */
export type Reply = { ok: true; value: unknown } | { ok: false; message: string }
