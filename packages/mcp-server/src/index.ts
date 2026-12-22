import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { localhostHostValidation, localhostOriginValidation, NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node'
import { fromJsonSchema, McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'

/** What the team can do. `who` is the agent that asks, as given to `admit`. Each answer is text for that agent. */
export interface TeamTools<Who> {
  postMessage(who: Who, message: { to: string; text: string }): Promise<string>
  readMessages(who: Who): Promise<string>
  listTasks(who: Who): Promise<string>
  handOffTask(who: Who, task: HandOff): Promise<string>
  askUser(who: Who, question: { question: string; options: string[] }): Promise<string>
  /** Tools from connectors, such as ElevenLabs. */
  extraTools(who: Who): Promise<ExtraTool[]>
  useTool(who: Who, name: string, args: Record<string, unknown>): Promise<string>
}

export interface ExtraTool {
  name: string
  description: string
  /** A JSON schema, as the connector gave it. */
  inputSchema: Record<string, unknown>
}

export interface HandOff {
  to: string
  title: string
  instructions: string
  /** Titles of tasks in the same request that must be done first. */
  after: string[]
}

/** Which tools an agent gets. Tools it cannot use would only cost tokens. */
export interface Offer {
  /** It has teammates. */
  team: boolean
  /** The user wants to be asked. */
  ask: boolean
  /** Connector tools, such as ElevenLabs. */
  tools?: boolean
}

/** Where an agent finds the team tools, and the key that says who it is. */
export interface TeamAccess { url: string; token: string }

/** The answer is no, and the agent should read why. */
export class Refusal extends Error {
  override name = 'Refusal'
}

const ABOUT = 'Tools to work with the other agents in your Ensemble team, and with the user.'

/**
 * The tools every agent in a team gets. Reachable from this computer only, and
 * only with a key that Ensemble hands out for one run of one agent.
 */
export class TeamServer<Who> {
  private readonly tools: TeamTools<Who>
  private readonly members = new Map<string, { who: Who; offer: Offer }>()
  private started: Promise<{ http: Server; url: string }> | null = null

  constructor(tools: TeamTools<Who>) {
    this.tools = tools
  }

  async admit(who: Who, offer: Offer = { team: true, ask: true }): Promise<TeamAccess> {
    this.started ??= this.listen()
    const { url } = await this.started
    const token = randomBytes(32).toString('base64url')
    this.members.set(token, { who, offer })
    return { url, token }
  }

  /** The key stops working at once. */
  dismiss({ token }: TeamAccess): void {
    this.members.delete(token)
  }

  async close(): Promise<void> {
    this.members.clear()
    const started = this.started
    this.started = null
    if (!started) return
    const { http } = await started
    http.closeAllConnections()
    await new Promise((resolve) => http.close(resolve))
  }

  private async listen(): Promise<{ http: Server; url: string }> {
    const http = createServer((req, res) => {
      this.answer(req, res).catch((error) => {
        console.error('Team server failed', error)
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject)
      http.listen(0, '127.0.0.1', resolve)
    })
    return { http, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp` }
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // A web page open in the user's browser must not get in either.
    if (!validHost(req, res) || !validOrigin(req, res)) return
    const member = this.members.get(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '')
    if (!member) { res.writeHead(401).end(); return }
    // No session is kept, so there is nothing to listen to or to end.
    if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }).end(); return }

    const server = await this.serverFor(member.who, member.offer)
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.once('close', () => { void server.close() })
    await server.connect(transport)
    await transport.handleRequest(req, res)
  }

  private async serverFor(who: Who, offer: Offer): Promise<McpServer> {
    const server = new McpServer({ name: 'ensemble', version: '0.1.1' }, { instructions: ABOUT })
    for (const tool of offer.tools ? await this.tools.extraTools(who).catch(() => []) : []) {
      server.registerTool(tool.name, {
        description: tool.description,
        inputSchema: fromJsonSchema<Record<string, unknown>>(tool.inputSchema as Parameters<typeof fromJsonSchema>[0])
      }, (args) => reply(() => this.tools.useTool(who, tool.name, args)))
    }
    if (offer.ask) {
      server.registerTool('ask_user', {
        description: 'Ask the user one question that only they can decide. The answer may take hours, so your turn ends with it: finish what does not depend on the answer, ask, and stop. You are continued with the answer.',
        inputSchema: z.object({
          question: z.string().trim().min(1).max(1000).describe('One short question in the language of the user, without technical words.'),
          options: z.array(z.string().trim().min(1).max(120)).max(4).default([])
            .describe('Two to four possible answers, the one you recommend first. The user can also write their own.')
        })
      }, (question) => reply(() => this.tools.askUser(who, question)))
    }
    if (!offer.team) return server

    server.registerTool('post_message', {
      description: 'Tell a teammate something they need to know, such as a decision, a file name or a problem. A teammate who is working gets it right away; others get it with their next task. It does not start any work: use hand_off_task for that.',
      inputSchema: z.object({
        to: z.string().describe('The role of the teammate, such as "Writer", or "everyone".'),
        text: z.string().trim().min(1).max(4000)
      })
    }, (message) => reply(() => this.tools.postMessage(who, message)))

    server.registerTool('read_messages', {
      description: 'Read the latest messages to and from you. New messages also reach you by themselves.',
      annotations: { readOnlyHint: true }
    }, () => reply(() => this.tools.readMessages(who)))

    server.registerTool('list_tasks', {
      description: 'See who is in the team, and what everybody has done, is doing, and will do next.',
      annotations: { readOnlyHint: true }
    }, () => reply(() => this.tools.listTasks(who)))

    server.registerTool('hand_off_task', {
      description: 'Give a teammate a task that follows on yours. It starts after you have finished, with your work already in their folder. Do not wait for it. Hand off only what the request needs and what fits their role better than yours.',
      inputSchema: z.object({
        to: z.string().describe('The role of the teammate, such as "Writer".'),
        title: z.string().trim().min(1).max(80).describe('A few plain words, for the user.'),
        instructions: z.string().trim().min(1).max(8000)
          .describe('Everything they need: what to make, which files, and what done looks like. They cannot see your conversation.'),
        after: z.array(z.string()).max(10).default([])
          .describe('Titles of other tasks in this request that must be done before this one. Tasks without it run at the same time.')
      })
    }, (task) => reply(() => this.tools.handOffTask(who, task)))
    return server
  }
}

const validHost = localhostHostValidation()
const validOrigin = localhostOriginValidation()

async function reply(work: () => Promise<string>) {
  const say = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError })
  try {
    return say(await work())
  } catch (error) {
    if (error instanceof Refusal) return say(error.message, true)
    console.error('Team tool failed', error)
    return say('That did not work. Continue without it.', true)
  }
}
