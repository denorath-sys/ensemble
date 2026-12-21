// What every agent CLI looks like to the rest of Ensemble. No Node imports here.

export type AgentEvent =
  /** externalId is the CLI's own session id, needed to continue later. */
  | { type: 'started'; externalId: string; model: string | null; cliVersion: string | null }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; summary: string }
  | { type: 'tool_result'; id: string; ok: boolean }
  | { type: 'denied'; tool: string; reason: string }
  | { type: 'limit'; state: 'ok' | 'near' | 'reached'; resetsAt: number | null }
  | ({ type: 'finished' } & RunResult)

export interface RunResult {
  outcome: 'ok' | 'failed' | 'stopped'
  /** The agent's closing message, or what went wrong. */
  message: string
  inputTokens: number | null
  outputTokens: number | null
}

export interface SetupStatus {
  installed: boolean
  version: string | null
  signedIn: boolean
  /** 'plan' = the user's account with the provider. 'per_use' = an API key or cloud account that bills per use. */
  billing: 'plan' | 'per_use' | 'free' | null
}

export interface UsageLimit {
  name: string
  usedPercent: number
  /** Seconds since 1970. */
  resetsAt: number | null
}

export interface StartOptions {
  workdir: string
  prompt: string
  /** Added to the CLI's own instructions: team, role and rules. */
  instructions: string
  /** Paths the agent must not write to, even from a shell command. */
  protectedPaths: string[]
  /** The team's tool server. The token is this agent's own and works only during this run. */
  team?: { url: string; token: string }
  /** Continue this earlier session instead of starting a new one. */
  resume?: string
  /** A conversation: the agent may read and search, but changes no file and runs no command. */
  readOnly?: boolean
}

export interface AgentRun {
  /** Every event in order, ending with exactly one 'finished'. */
  stream(): AsyncIterable<AgentEvent>
  /** Adds a message while the agent is working. False when it came too late to be read. */
  send(message: string): Promise<boolean>
  stop(): void
  status(): 'running' | 'finished'
}

export interface SignIn {
  /** The provider's own sign-in page, in case the browser did not open by itself. */
  url: Promise<string | null>
  /** Resolves when the CLI's sign-in command ends. Check status() afterwards. */
  done: Promise<void>
  cancel(): void
}

export interface AgentAdapter {
  id: string
  name: string
  /** Something the user should know before using it, such as what happens to their data. */
  note: string | null
  status(): Promise<SetupStatus>
  /** Runs the provider's official installer. */
  install(): Promise<void>
  /** Runs the CLI's own sign-in command. Ensemble never sees the credentials. */
  signIn(): Promise<SignIn>
  start(options: StartOptions): Promise<AgentRun>
  /** How much of the plan is used, where the CLI reports it. */
  usage?(): Promise<UsageLimit[]>
}
