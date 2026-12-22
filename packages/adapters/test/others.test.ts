import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAdapters, type AgentEvent, type AgentRun } from '../src'
import { isAllowed, OPENCODE, parseTool } from '../src/acp'
import { parseLimits } from '../src/codex'
import { capture } from '../src/process'
import { shownPath } from '../src/run'
import { canConfine, confine } from '../src/sandbox'

const [, codex, agy, opencode] = createAdapters(dirname(fileURLToPath(import.meta.url))) as Required<ReturnType<typeof createAdapters>>
let dir: string
let work: string
const options = (prompt: string) => ({ workdir: work, prompt, instructions: 'You are the Coder.', protectedPaths: [join(work, '.git')] })

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ensemble-others-')))
  work = join(dir, 'work')
  mkdirSync(work)
  process.env.FAKE_CLAUDE_HOME = dir
})
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }))

async function collect(run: AgentRun): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const e of run.stream()) if (e.type !== 'typing') events.push(e)
  return events
}
const run = async (adapter: typeof codex, prompt: string, resume?: string) =>
  collect(await adapter!.start({ ...options(prompt), ...(resume ? { resume } : {}) }))

describe('Codex', () => {
  it('signs in, reports limits and works', async () => {
    expect(await codex!.status()).toMatchObject({ installed: true, version: '9.9.9', signedIn: false })
    const signIn = await codex!.signIn()
    expect(await signIn.url).toBe('https://auth.openai.com/oauth/authorize?fake=1')
    await signIn.done
    expect(await codex!.status()).toMatchObject({ signedIn: true, billing: 'plan' })
    expect(await codex!.usage!()).toEqual([
      { name: '5-hour limit', usedPercent: 40, resetsAt: 1800000000 }, { name: 'Weekly limit', usedPercent: 12, resetsAt: null }
    ])
    const events = await run(codex, 'Make it')
    expect(events.map((e) => e.type)).toEqual(['started', 'tool', 'tool_result', 'tool', 'tool_result', 'text', 'finished'])
    expect(events[1]).toMatchObject({ summary: 'Changing codex.txt' })
    expect(events[4]).toMatchObject({ ok: false })
    expect(events.at(-1)).toEqual({ type: 'finished', outcome: 'ok', message: 'Codex is done.', inputTokens: 7, outputTokens: 3 })
    expect(readFileSync(join(work, 'codex.txt'), 'utf8')).toBe('workspaceWrite')
  })

  it('reports a reached limit, and continues an earlier thread', async () => {
    expect((await run(codex, 'FAIL')).slice(1)).toMatchObject([{ type: 'limit', state: 'reached' }, { outcome: 'failed', message: 'You hit your usage limit.' }])
    expect((await run(codex, 'Go on', 'old-thread'))[0]).toMatchObject({ externalId: 'old-thread' })
  })

  it('names limits by their length and skips missing ones', () => {
    expect(parseLimits({ primary: { usedPercent: 1, windowDurationMins: 43200 }, secondary: null })).toEqual([{ name: '30-day limit', usedPercent: 1, resetsAt: null }])
  })
})

describe('ACP agents', () => {
  it('uses OpenCode without an account, on a free model only', async () => {
    expect(await opencode!.status()).toEqual({ installed: true, version: '9.9.9', signedIn: true, billing: 'free' })
    const events = await run(opencode, 'Make it')
    expect(events).toMatchObject([
      { type: 'started', externalId: 's1', model: 'opencode/deepseek-v9-free', cliVersion: '9.9.9' },
      { type: 'text', text: 'Starting the work.' },
      { type: 'tool', summary: 'Changing opencode.txt' }, { type: 'tool_result', ok: true },
      { type: 'text' }, { type: 'finished', outcome: 'ok', message: 'Finished with opencode/deepseek-v9-free.' }
    ])
    expect(OPENCODE.chooseModel!(['openai/gpt', 'anthropic/claude', 'opencode/gpt-6-luna'])).toBeNull()
  })

  it('refuses to run when only paid models are offered', async () => {
    process.env.FAKE_PAID_ONLY = '1'
    const events = await run(opencode, 'Make it')
    delete process.env.FAKE_PAID_ONLY
    expect(events).toMatchObject([{ type: 'finished', outcome: 'failed', message: 'OpenCode offers no free model right now.' }])
  })

  it('needs a sign-in for Antigravity, and continues sessions', async () => {
    expect(await run(agy, 'Make it')).toMatchObject([{ outcome: 'failed', message: 'Antigravity is not signed in.' }])
    const signIn = await agy!.signIn()
    expect(await signIn.url).toMatch(/^https:\/\/accounts\.google\.com\//)
    await signIn.done
    expect(await agy!.status()).toMatchObject({ signedIn: true, billing: 'plan' })
    expect(await agy!.usage!()).toEqual([{ name: 'Gemini Models, weekly limit', usedPercent: 25, resetsAt: 1800000000 }])
    expect((await run(agy, 'Make it', 'old'))[0]).toMatchObject({ type: 'started', externalId: 'old' })
  })

  it('refuses changes outside the folder, and says so', async () => {
    const events = await run(opencode, 'OUTSIDE')
    expect(events.filter((e) => e.type === 'denied')).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ outcome: 'ok' })
    expect((await run(opencode, 'CANCEL')).at(-1)).toMatchObject({ outcome: 'failed' })
  })

  it('makes an agent go on when it stops silently after a refusal', async () => {
    const events = await run(opencode, 'SILENT')
    expect(events.at(-1)).toMatchObject({ outcome: 'ok', message: 'Finished with opencode/deepseek-v9-free.' })
    process.env.FAKE_NEVER = '1'
    const never = await run(opencode, 'Make it')
    delete process.env.FAKE_NEVER
    expect(never.filter((e) => e.type === 'denied')).toHaveLength(4)
    expect(never.at(-1)).toMatchObject({ outcome: 'failed', message: 'The agent stopped after something was not allowed.' })
  })

  it.runIf(canConfine())('stops a command that writes outside the folder', async () => {
    // Not in the temp folder, because that one is open to agents.
    process.env.FAKE_ESCAPE = join(homedir(), `.ensemble-test-${process.pid}`)
    const events = await run(opencode, 'ESCAPE')
    const escaped = existsSync(process.env.FAKE_ESCAPE)
    if (escaped) rmSync(process.env.FAKE_ESCAPE)
    expect(escaped).toBe(false)
    expect(events.at(-1)).toMatchObject({ message: 'Blocked.' })
  })

  it('only reads in a conversation, and goes on with the same session', async () => {
    for (const adapter of [codex, opencode]) {
      const first = await collect(await adapter!.start({ ...options('TALK hello'), readOnly: true }))
      expect(existsSync(join(work, 'talk.txt'))).toBe(false)
      const id = first.find((e) => e.type === 'started')!
      const again = await collect(await adapter!.start({ ...options('TALK more'), readOnly: true, resume: id.type === 'started' ? id.externalId : '' }))
      expect(first.at(-1)).toMatchObject({ outcome: 'ok', message: expect.stringMatching(/^First, .* says: hello$/) })
      expect(again.at(-1)).toMatchObject({ outcome: 'ok', message: expect.stringMatching(/^Again, .* says: more$/) })
    }
  })

  it('decides what is allowed', () => {
    const at = (kind: string, path?: string) => ({ kind, locations: path ? [{ path }] : [] })
    expect(isAllowed(at('edit', '/w/a.txt'), '/w', false)).toBe(true)
    expect(isAllowed(at('edit', '/w/../x'), '/w', true)).toBe(false)
    expect(isAllowed(at('edit', '/wide/x'), '/w', true)).toBe(false)
    expect(isAllowed(at('read', '/home/me/.ssh/id'), '/w', true)).toBe(false)
    expect(isAllowed(at('edit'), '/w', false)).toBe(false)
    expect(isAllowed(at('execute', '/w'), '/w', false)).toBe(false)
    expect(isAllowed(at('execute', '/w'), '/w', true)).toBe(true)
    expect(isAllowed(at('switch_mode'), '/w', true)).toBe(false)
    // A conversation reads only.
    expect(isAllowed(at('read', '/w/a.txt'), '/w', true, true)).toBe(true)
    expect(isAllowed(at('edit', '/w/a.txt'), '/w', true, true)).toBe(false)
    expect(isAllowed(at('execute', '/w'), '/w', true, true)).toBe(false)
    expect(isAllowed({ name: 'call_mcp_tool', rawInput: { ServerName: 'ensemble' } }, '/w', true, true)).toBe(false)
  })

  it('shows a call once, when its details are known', () => {
    const shown = new Set<string>()
    expect(parseTool({ toolCallId: '1', kind: 'edit', status: 'pending' }, shown, '/w')).toEqual([])
    expect(parseTool({ toolCallId: '1', kind: 'edit', status: 'in_progress', locations: [{ path: '/w/a' }] }, shown, '/w')).toMatchObject([{ summary: 'Changing a' }])
    expect(parseTool({ toolCallId: '1', status: 'completed' }, shown, '/w')).toEqual([{ type: 'tool_result', id: '1', ok: true }])
  })

  it.runIf(canConfine())('lets commands use normal tools, but not open apps', async () => {
    const inside = (file: string, ...args: string[]) => {
      const c = confine(file, args, { workdir: work, protectedPaths: [], dataDirs: [], settings: [] })
      return capture(c.file, c.args, 10_000)
    }
    const [git, python, open, script, app] = await Promise.all([
      inside('/usr/bin/git', '--version'), inside('/usr/bin/python3', '-c', 'print(1)'),
      inside('/usr/bin/open', '-h'), inside('/usr/bin/osascript', '-e', 'return 1'),
      inside('/System/Applications/Calculator.app/Contents/MacOS/Calculator')
    ])
    expect([git.code, python.code]).toEqual([0, 0])
    for (const result of [open, script, app]) expect(result.stderr).toMatch(/not permitted/)
  })

  // The sandbox is macOS's; its rules are only made there.
  it.runIf(process.platform === 'darwin')('quotes paths in the sandbox rules, and hides other agents’ sign-ins', () => {
    const { args } = confine('/bin/x', ['acp'], { workdir: '/a "b', protectedPaths: [], dataDirs: ['.gemini'], settings: [] })
    expect(args[1]).toContain('(subpath "/a \\"b")')
    const hidden = args[1]!.split('\n').find((l) => l.startsWith('(deny file-read*'))!
    expect(hidden).toContain('/.codex"')
    expect(hidden).not.toContain('/.gemini"')
  })
})

describe('attached files and live text', () => {
  it('shows pictures to the model, and a message while it is being written', async () => {
    const dir2 = join(dir, 'given files')
    mkdirSync(dir2)
    writeFileSync(join(dir2, 'a.png'), 'picture')
    for (const [adapter, answer] of [[codex, 'First, Codex says: hi [sees 1]'], [opencode, expect.stringMatching(/ says: hi \[sees 1, may true,false\]$/)]] as const) {
      const events: AgentEvent[] = []
      const started = await adapter!.start({ ...options('TALK hi'), readOnly: true, readDirs: [dir2], images: [join(dir2, 'a.png')] })
      for await (const e of started.stream()) events.push(e)
      expect(events.at(-1)).toMatchObject({ outcome: 'ok', message: answer })
      const typed = events.flatMap((e) => (e.type === 'typing' ? [e.text] : []))
      expect(typed.length).toBeGreaterThan(2)
      expect(typed.every((text, n) => n === 0 || text.startsWith(typed[n - 1]!.trimEnd()))).toBe(true)
      expect(typed.at(-1)).toEqual(answer)
    }
  })

  it('calls attached files by their name, and shows where any other file outside the work folder is', () => {
    expect(shownPath('/w/art/a.png', '/w')).toBe(join('art', 'a.png'))
    expect(shownPath('/w/..a.png', '/w')).toBe('..a.png')
    expect(shownPath('/data/given/1/a.png', '/data/w', ['/data/given/1'])).toBe('a.png')
    expect(shownPath('/etc/hosts', '/data/w', ['/data/given/1'])).toBe('/etc/hosts')
  })

  it('opens attached files for reading only', () => {
    const call = (kind: string, path: string) => isAllowed({ kind, locations: [{ path }] }, '/w', true, false, ['/given/1'])
    expect(call('read', '/given/1/a.png')).toBe(true)
    expect(call('edit', '/given/1/a.png')).toBe(false)
    expect(call('read', '/given/2/a.png')).toBe(false)
    expect(call('read', '/given/1/../2/a.png')).toBe(false)
    expect(call('read', 'notes.txt')).toBe(true)
  })
})
