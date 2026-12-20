import type { SetupStatus, UsageLimit } from '@ensemble/adapters/types'
import type {
  AddAgentInput, ApprovalLevel, CreateProjectInput, OpenFolderInput, OpenFolderResult, ProjectDetail, ProjectSummary,
  StartTaskInput, StartTaskResult, Team
} from '@ensemble/core/types'

export interface AgentSetup extends SetupStatus {
  id: string
  name: string
  note: string | null
  usage: UsageLimit[]
  /** Work going on in the background for this agent. */
  busy: 'installing' | 'signing_in' | null
  problem: string | null
}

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
  getTeam(projectId: string): Promise<Team>
  addAgent(input: AddAgentInput): Promise<void>
  removeAgent(agentId: string): Promise<void>
  startTask(input: StartTaskInput): Promise<StartTaskResult>
  continueTask(taskId: string): Promise<void>
  stopTask(taskId: string): Promise<void>
  cancelTask(taskId: string): Promise<void>
  answerQuestion(questionId: string, answer: string): Promise<void>
  goBack(projectId: string, checkpointId: string): Promise<ProjectDetail>
  getSetups(recheck?: boolean): Promise<AgentSetup[]>
  installAgent(id: string): Promise<void>
  signIn(id: string): Promise<void>
  reopenSignIn(id: string): Promise<void>
  cancelSignIn(id: string): Promise<void>
}

export const API_METHODS = [
  'listProjects', 'openProject', 'createProject', 'openFolder', 'updateProject',
  'forgetProject', 'revealProject', 'defaultParentDir', 'chooseFolder',
  'getTeam', 'addAgent', 'removeAgent', 'startTask', 'continueTask', 'stopTask', 'cancelTask',
  'answerQuestion', 'goBack',
  'getSetups', 'installAgent', 'signIn', 'reopenSignIn', 'cancelSignIn'
] as const satisfies readonly (keyof EnsembleApi)[]

/** Sent to the window when something changed: a project id, or 'setup'. */
export const CHANGED = 'changed'

/** Electron rewrites thrown errors, so results cross the bridge in an envelope. */
export type Reply = { ok: true; value: unknown } | { ok: false; message: string }
