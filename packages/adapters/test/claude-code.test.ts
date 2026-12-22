import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ClaudeCodeAdapter, type AgentEvent, type AgentRun } from '../src'
import { buildArgs, parseAuth, parseMessage, parsePiece } from '../src/claude-code'

const fake = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url))
const adapter = new ClaudeCodeAdapter(fake)
let dir: string
const options = (prompt: string) => ({ workdir: dir, prompt, instructions: 'You are the Coder.', protectedPaths: ['/p/.git'] })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ensemble-adapter-'))
  process.env.FAKE_CLAUDE_HOME = dir
})
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }))

async function collect(run: AgentRun, onEvent?: (e: AgentEvent) => void): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const e of run.stream()) { if (e.type !== 'typing') events.push(e); onEvent?.(e) }
  return events
}

describe('setup', () => {
  it('signs in through the CLI and never exposes the account', async () => {
    expect(await adapter.status()).toEqual({ installed: true, version: '9.9.9', signedIn: false, billing: null })
    const signIn = await adapter.signIn()
    expect(await signIn.url).toBe('https://claude.ai/oauth/authorize?fake=1')
    await signIn.done
    expect(await adapter.status()).toEqual({ installed: true, version: '9.9.9', signedIn: true, billing: 'plan' })
  })

  it('can cancel signing in', async () => {
    const signIn = await adapter.signIn()
    await signIn.url
    signIn.cancel()
    await signIn.done
    expect((await adapter.status()).signedIn).toBe(false)
  })

  it('reports a missing CLI', async () => {
    const none = new ClaudeCodeAdapter('/nope/claude')
    await expect(none.status()).rejects.toThrow()
    await expect(collect(await none.start(options('x')))).resolves.toMatchObject([{ type: 'finished', outcome: 'failed' }])
  })

  it('marks API keys as billed per use', () => {
    expect(parseAuth('{"loggedIn":true,"authMethod":"api_key"}')).toEqual({ signedIn: true, billing: 'per_use' })
    expect(parseAuth('garbage')).toEqual({ signedIn: false, billing: null })
  })
})

describe('run', () => {
  it('streams events in order and ends once', async () => {
    const run = await adapter.start(options('Make a page'))
    expect(run.status()).toBe('running')
    const events = await collect(run)
    expect(events.map((e) => e.type)).toEqual(['started', 'text', 'limit', 'denied', 'tool', 'tool_result', 'finished'])
    expect(events.at(-1)).toEqual({ type: 'finished', outcome: 'ok', message: 'The page is ready.', inputTokens: 10, outputTokens: 5 })
    expect(run.status()).toBe('finished')
    expect(await adapter.usage()).toEqual([
      { name: '5-hour limit', usedPercent: 63, resetsAt: 1800000000 }, { name: 'Weekly limit', usedPercent: expect.closeTo(56), resetsAt: null }
    ])
  })

  it('stops quickly', async () => {
    const run = await adapter.start(options('SLOW'))
    const began = Date.now()
    const events = await collect(run, (e) => { if (e.type === 'tool') run.stop() })
    expect(events.at(-1)).toMatchObject({ type: 'finished', outcome: 'stopped' })
    expect(Date.now() - began).toBeLessThan(5000)
  })

  it('reports a limit and a crash as failures', async () => {
    expect((await collect(await adapter.start(options('FAIL')))).at(-1)).toMatchObject({ outcome: 'failed', message: 'You have hit your session limit' })
    expect((await collect(await adapter.start(options('CRASH')))).at(-1)).toMatchObject({ outcome: 'failed', message: 'boom' })
  })

  it('continues an earlier session', async () => {
    const events = await collect(await adapter.start({ ...options('NOTHING'), resume: 'abc' }))
    expect(events[0]).toMatchObject({ type: 'started', externalId: 'abc' })
  })
})

describe('conversation', () => {
  it('only reads, and goes on with the same session', async () => {
    const first = await collect(await adapter.start({ ...options('TALK names please'), readOnly: true }))
    expect(first.some((e) => e.type === 'denied' && e.tool === 'Write')).toBe(true)
    expect(existsSync(join(dir, 'talk.txt'))).toBe(false)
    expect(first.at(-1)).toMatchObject({ outcome: 'ok', message: 'First, Claude says: names please' })
    const again = await collect(await adapter.start({ ...options('TALK more'), readOnly: true, resume: 'abc' }))
    expect(again.at(-1)).toMatchObject({ message: 'Again, Claude says: more' })
  })

  it('shows a message while it is being written', async () => {
    const seen: string[] = []
    for await (const e of (await adapter.start({ ...options('TALK three little words'), readOnly: true })).stream()) {
      if (e.type === 'typing' || e.type === 'text') seen.push(`${e.type}: ${e.text}`)
    }
    expect(seen[0]).toBe('typing: First, ')
    expect(seen.at(-2)).toBe('typing: First, Claude says: three little words')
    expect(seen.at(-1)).toBe('text: First, Claude says: three little words')
  })

  it('may read the folders with attached files', () => {
    const args = buildArgs({ ...options('x'), readOnly: true, readDirs: ['/a b/1', '/a b/2'], resume: 's' })
    expect(args.slice(args.indexOf('--add-dir'))).toEqual(['--add-dir', '/a b/1', '/a b/2', '--resume', 's'])
    expect(buildArgs(options('x'))).not.toContain('--add-dir')
  })

  it('offers reading and searching tools only', () => {
    const args = buildArgs({ ...options('x'), readOnly: true })
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep,WebSearch')
  })
})

describe('flags and parsing', () => {
  it('never skips permissions or turns off the subscription, and keeps the sandbox strict', () => {
    const args = buildArgs(options('x'))
    expect(args.join(' ')).not.toMatch(/dangerously|bypassPermissions|--bare/)
    const { sandbox } = JSON.parse(args[args.indexOf('--settings') + 1]!)
    expect(sandbox).toMatchObject({
      enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: ['/p/.git'] }
    })
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('')
  })

  it('reads the real signed-out output of version 2.1.353', () => {
    const real = { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', usage: { input_tokens: 0, output_tokens: 0 } }
    expect(parseMessage(real, '/w').result).toMatchObject({ outcome: 'failed', message: 'Not logged in · Please run /login' })
  })

  it('takes only the text of the main conversation from the pieces', () => {
    const piece = (event: object, parent: string | null = null) => parsePiece({ type: 'stream_event', parent_tool_use_id: parent, event })
    expect(piece({ type: 'content_block_start', content_block: { type: 'tool_use' } })).toBe('new')
    expect(piece({ type: 'content_block_delta', delta: { type: 'text_delta', text: ' and' } })).toEqual({ text: ' and' })
    expect(piece({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } })).toBeNull()
    expect(piece({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } }, 'helper')).toBeNull()
    expect(piece({ type: 'message_stop' })).toBeNull()
    expect(parsePiece({ type: 'assistant' })).toBeNull()
  })

  it('ignores unknown and malformed messages', () => {
    for (const m of [null, 5, 'x', [], {}, { type: 'new_thing' }, { type: 'assistant' }, { type: 'assistant', message: { content: 'x' } }]) {
      expect(parseMessage(m, '/w')).toEqual({ events: [] })
    }
  })
})
