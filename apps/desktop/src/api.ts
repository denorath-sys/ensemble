import type { CatalogEntry } from '@ensemble/adapters'
import type { SetupStatus, UsageLimit } from '@ensemble/adapters/types'
import type {
  AddAgentInput, ApprovalLevel, Attachment, ProjectResult, Chat, ChatSummary, ConnectorView, NewChatInput, SendChatInput, Estimate, CreateProjectInput, OpenFolderInput, OpenFolderResult, ProjectDetail, ProjectSummary,
  StartTaskInput, StartTaskResult, Team
} from '@ensemble/core/types'

export interface AgentSetup extends SetupStatus {
  id: string
  name: string
  note: string | null
  usage: UsageLimit[]
  /** Work going on in the background for this agent. */
  busy: 'installing' | 'signing_in' | 'connecting' | null
  problem: string | null
}

/** A project in the sidebar, with whether its team is busy or waits for the user. */
export interface ProjectItem extends ProjectSummary {
  state: 'working' | 'asks' | null
}

/** The ACP registry as the window shows it. */
export interface CatalogView {
  entries: (CatalogEntry & { installed: boolean; installing: boolean })[]
  fetchedAt: number | null
  /** The registry could not be reached, so this is the last list seen. */
  offline: boolean
}

/** Everything the window may ask the app to do. */
export interface EnsembleApi {
  listProjects(): Promise<ProjectItem[]>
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
  /** The project's files, and what a request made or changed. Without a request: only the files. */
  getResult(projectId: string, requestId: string | null): Promise<ProjectResult>
  getDiff(projectId: string, requestId: string, file: string): Promise<string>
  /** Null when the file is not text, or too long to read here. */
  getText(projectId: string, file: string): Promise<string | null>
  revealFile(projectId: string, file: string): Promise<void>
  /** Keeps a copy of a file the user wants to send along. */
  addAttachment(name: string, data: ArrayBuffer): Promise<Attachment>
  removeAttachment(id: string): Promise<void>
  /** Whether the user hears about finished work and questions while another app is in front. */
  getNotify(): Promise<boolean>
  setNotify(on: boolean): Promise<void>
  goBack(projectId: string, checkpointId: string): Promise<ProjectDetail>
  getSetups(recheck?: boolean): Promise<AgentSetup[]>
  installAgent(id: string): Promise<void>
  signIn(id: string): Promise<void>
  /** Takes the step an agent's setup asks for, such as turning on a server on this computer. */
  connectAgent(id: string): Promise<void>
  chooseModel(id: string, model: string): Promise<void>
  reopenSignIn(id: string): Promise<void>
  cancelSignIn(id: string): Promise<void>
  getCatalog(refresh?: boolean): Promise<CatalogView>
  installFromCatalog(id: string): Promise<void>
  getEstimates(): Promise<Record<string, Estimate>>
  getConnectors(): Promise<ConnectorView[]>
  setConnectorKey(id: string, key: string): Promise<void>
  removeConnectorKey(id: string): Promise<void>
  setConnectorAsk(id: string, ask: boolean): Promise<void>
  installConnectorProgram(id: string): Promise<void>
  /** Opens the service's own sign-in page, and waits until the user is back. */
  signInConnector(id: string): Promise<void>
  cancelConnectorSignIn(id: string): Promise<void>
  signOutConnector(id: string): Promise<void>
  /** Opens a web page in the browser. Only https. */
  openLink(url: string): Promise<void>
  listChats(): Promise<ChatSummary[]>
  getChat(id: string): Promise<Chat>
  /** The newest conversation about a project, if there is one. */
  getProjectChat(projectId: string): Promise<Chat | null>
  newChat(input: NewChatInput): Promise<Chat>
  sendChat(input: SendChatInput): Promise<Chat>
  /** Who the next message goes to. */
  chooseChatAgents(chatId: string, adapters: string[]): Promise<Chat>
  stopChat(chatId: string): Promise<void>
  removeChat(chatId: string): Promise<void>
}

export const API_METHODS = [
  'listProjects', 'openProject', 'createProject', 'openFolder', 'updateProject',
  'forgetProject', 'revealProject', 'defaultParentDir', 'chooseFolder',
  'getTeam', 'addAgent', 'removeAgent', 'startTask', 'continueTask', 'stopTask', 'cancelTask',
  'answerQuestion', 'goBack', 'getResult', 'getDiff', 'getText', 'revealFile',
  'addAttachment', 'removeAttachment', 'getNotify', 'setNotify',
  'getSetups', 'installAgent', 'connectAgent', 'chooseModel', 'signIn', 'reopenSignIn', 'cancelSignIn',
  'getCatalog', 'installFromCatalog', 'getEstimates',
  'getConnectors', 'setConnectorKey', 'removeConnectorKey', 'setConnectorAsk', 'installConnectorProgram', 'openLink',
  'signInConnector', 'cancelConnectorSignIn', 'signOutConnector',
  'listChats', 'getChat', 'getProjectChat', 'newChat', 'sendChat', 'chooseChatAgents', 'stopChat', 'removeChat'
] as const satisfies readonly (keyof EnsembleApi)[]

/** Sent to the window when something changed: a project or chat id, 'chats', 'setup', 'catalog' or 'connectors'. */
export const CHANGED = 'changed'

/** Sent while an agent writes, with the message as far as it has come. */
export const TYPING = 'typing'
/** Whose message: an agent in a project's team, or one answer in a chat. */
export const agentKey = (agentId: string) => `agent ${agentId}`
export const answerKey = (messageId: number) => `answer ${messageId}`

/** Sent when the user clicked a notification: show this. */
export const GO = 'go'
export type Place = { projectId: string } | { chatId: string }

/** Where the window shows files from: a project's under its id, and what the user attached under 'attachments'. */
export const PREVIEW_SCHEME = 'preview'
export const previewUrl = (projectId: string, file: string) => `${PREVIEW_SCHEME}://${projectId}/${file.split('/').map(encodeURIComponent).join('/')}`
export const attachmentUrl = (id: string) => `${PREVIEW_SCHEME}://attachments/${id}`

/** Electron rewrites thrown errors, so results cross the bridge in an envelope. */
export type Reply = { ok: true; value: unknown } | { ok: false; message: string }
