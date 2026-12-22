import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TeamServer } from '@ensemble/mcp-server'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createAdapters, type AgentEvent } from '../src'
import { isAllowed, parseTool } from '../src/acp'
import { buildArgs } from '../src/claude-code'
import { parseItem } from '../src/codex'
// @ts-expect-error Plain JavaScript, also used by the app tests.
import { startLmStudio } from './fake-local.mjs'

const adapters = createAdapters(fileURLToPath(new URL('.', import.meta.url)))
let workdir: string
let server: TeamServer<string>
let studio: { url: string; close(): void }
beforeEach(async () => {
  studio = await startLmStudio() // For the local model.
  process.env.FAKE_LM_STUDIO = studio.url
  workdir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-team-')))
  writeFileSync(join(workdir, 'agy-signed-in'), '') // Read by the stand-in.
  server = new TeamServer<string>({
    postMessage: async (who, { to }) => `${who} wrote to ${to}`,
    readMessages: async () => '', listTasks: async () => '', handOffTask: async () => '', askUser: async () => '',
    extraTools: async () => [], useTool: async () => ''
  })
})
afterEach(async () => { studio.close(); delete process.env.FAKE_LM_STUDIO; await server.close(); rmSync(workdir, { recursive: true, force: true }) })

it.each(adapters.map((a) => [a.name, a] as const))('%s reaches the team with its own key', async (name, adapter) => {
  const run = await adapter.start({
    workdir, prompt: 'Make it\nTEAM post_message {"to":"Writer","text":"hi"}', instructions: '', protectedPaths: [],
    team: await server.admit(name)
  })
  const events: AgentEvent[] = []
  for await (const event of run.stream()) if (event.type !== 'typing') events.push(event)
  expect(events.some((e) => e.type === 'text' && e.text.includes(`${name} wrote to Writer`))).toBe(true)
  expect(await run.send('too late')).toBe(false)
})

it('keeps the key off the command line', () => {
  const args = buildArgs({ workdir: '/w', prompt: 'x', instructions: '', protectedPaths: [], team: { url: 'http://127.0.0.1:1/mcp', token: 'the-key' } })
  expect(args.join(' ')).not.toContain('the-key')
  expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__ensemble')
})

// Shapes seen with Antigravity 1.6.1, OpenCode 2.6.6 and the Codex protocol.
it('allows only the team’s own tool server', () => {
  const call = (ServerName: string) => ({ name: 'call_mcp_tool', kind: 'execute', rawInput: { ServerName, ToolName: 'post_message' } })
  expect(isAllowed(call('ensemble'), '/w', false)).toBe(true)
  expect(isAllowed(call('my-mail'), '/w', true)).toBe(false)
})

it('describes team tools in plain words', () => {
  const tool = (update: object) => parseTool({ toolCallId: 'x', status: 'in_progress', ...update }, new Set(), '/w').map((e) => 'summary' in e && e.summary)
  expect(tool({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool', rawInput: { ServerName: 'ensemble', ToolName: 'hand_off_task', Arguments: { to: 'Writer' } } })).toEqual(['Handing a task to Writer'])
  expect(tool({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool', rawInput: { ServerName: 'ensemble', ToolName: 'ask_user', Arguments: { question: 'Which colour?' } } })).toEqual(['Asking you something'])
  expect(tool({ name: 'read_file', kind: 'read', locations: [{ path: '/h/.gemini/antigravity-cli/mcp/ensemble/post_message.json' }] })).toEqual([])
  expect(tool({ kind: 'other', title: 'execute', rawInput: { code: 'return await tools.ensemble.post_message({ to: "Writer", text: "hi" })' } })).toEqual(['Writing to Writer'])
  expect(tool({ kind: 'other', title: 'execute', rawInput: { code: 'return await search({})' } })).toEqual(['Looking up its tools'])
  expect(parseItem({ type: 'mcpToolCall', id: '1', server: 'ensemble', tool: 'list_tasks', arguments: {} }, false, '/w')).toMatchObject({ summary: 'Looking at the team’s tasks' })
})
