#!/usr/bin/env node
// Stands in for the real CLI in tests: same commands, same output shapes, no account and no usage.
// The prompt decides what happens. State (signed in or not) lives in $FAKE_CLAUDE_HOME.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { demoFor, useTeam } from './fake-team.mjs'

const args = process.argv.slice(2)
const marker = join(process.env.FAKE_CLAUDE_HOME ?? process.cwd(), 'signed-in')
const out = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)

if (args[0] === '--version') {
  console.log('9.9.9 (Claude Code)')
} else if (args[0] === 'auth' && args[1] === 'status') {
  const loggedIn = existsSync(marker)
  console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none', email: 'private@example.com' }))
  process.exitCode = loggedIn ? 0 : 1
} else if (args[0] === 'auth' && args[1] === 'login') {
  process.stdout.write("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?fake=1\nPaste code here if prompted > ")
  await wait(Number(process.env.FAKE_LOGIN_MS ?? 400))
  writeFileSync(marker, '')
} else {
  const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null
  const session_id = resume ?? '11111111-2222-4333-8444-555555555555'
  const say = (content) => out({ type: 'assistant', parent_tool_use_id: null, session_id, message: { role: 'assistant', content } })
  // Word by word first, then the whole message, like the real one.
  const write_out = async (text) => {
    if (args.includes('--include-partial-messages')) {
      const piece = (event) => out({ type: 'stream_event', parent_tool_use_id: null, session_id, event })
      piece({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      for (const part of text.match(/\S+\s*/g) ?? []) {
        piece({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } })
        if (process.env.FAKE_TYPE_MS) await wait(Number(process.env.FAKE_TYPE_MS))
      }
      piece({ type: 'content_block_stop', index: 0 })
    }
    say([{ type: 'text', text }])
  }
  const tool = (id, name, input, is_error = false) => {
    say([{ type: 'tool_use', id, name, input }])
    out({ type: 'user', parent_tool_use_id: null, session_id, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error }] } })
  }
  const tools = args.includes('--tools') ? args[args.indexOf('--tools') + 1].split(',') : []
  const write = (name, body) => {
    const file_path = join(process.cwd(), name)
    if (!tools.includes('Write')) return out({ type: 'system', subtype: 'permission_denied', session_id, tool_name: 'Write', message: 'Not available' })
    writeFileSync(file_path, body)
    tool(`t-${name}`, 'Write', { file_path, content: body })
  }
  const result = (extra) => out({
    type: 'result', subtype: 'success', is_error: false, session_id, usage: { input_tokens: 10, output_tokens: 5 }, permission_denials: [], ...extra
  })

  const server = args.includes('--mcp-config') ? JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.ensemble : null
  const team = server && {
    url: server.url, token: server.headers.Authorization.replace(/^Bearer \$\{(\w+)\}$/, (_, name) => process.env[name])
  }

  for await (const line of createInterface({ input: process.stdin })) {
    const prompt = JSON.parse(line).message.content
    out({ type: 'system', subtype: 'init', session_id, model: 'fake-model', claude_code_version: '9.9.9', cwd: process.cwd(), tools: [] })
    console.log('not json')
    const demo = demoFor(prompt, 'claude')
    if (demo) {
      await useTeam((demo.team ?? []).map((t) => `TEAM ${t}`).join('\n'), team ?? undefined)
      for (const [name, body] of Object.entries(demo.files ?? {})) write(name, body)
      if (!demo.talk) out({ type: 'rate_limit_event', session_id, rate_limit_info: { status: 'allowed', resetsAt: 1800000000, unifiedWindows: { five_hour: { utilization: 0.31, resetsAt: 1800000000 }, seven_day: { utilization: 0.22 } } } })
      await wait(Number(process.env[demo.talk ? 'FAKE_TALK_MS' : 'FAKE_WORK_MS'] ?? 50))
      await write_out(demo.say)
      result({ result: demo.say })
      continue
    }
    if (prompt.includes('CRASH')) { process.stderr.write('boom\n'); process.exit(7) }
    if (prompt.includes('FAIL')) { result({ is_error: true, result: 'You have hit your session limit' }); continue }
    if (prompt.includes('SLOW')) {
      write('half.txt', 'half')
      await wait(30_000)
    }
    if (prompt.includes('CONFLICT')) {
      write('README.md', 'agent version\n')
      await wait(1200) // Time for the test to change the same file in the project.
      result({ result: 'Changed the readme.' })
      continue
    }
    if (prompt.includes('<<<<<<<') && process.env.FAKE_RESOLVE) {
      write('README.md', 'both versions\n')
      result({ result: 'Combined both.' })
      continue
    }
    const answers = await useTeam(prompt, team ?? undefined)
    if (answers) {
      say([{ type: 'text', text: answers }])
      await wait(Number(process.env.FAKE_TEAM_MS ?? 0))
    }
    if (prompt.includes('TALK')) {
      // A conversation: tries to write, which only works when it is allowed to.
      tool('t-read', 'Read', { file_path: join(process.cwd(), 'README.md') })
      write('talk.txt', 'should not be here')
      await wait(Number(process.env.FAKE_TALK_MS ?? 30))
      const answer = `${resume ? 'Again' : 'First'}, Claude says: ${prompt.slice(prompt.lastIndexOf('TALK') + 4).trim()}`
      await write_out(answer)
      result({ result: answer })
      continue
    }
    if (prompt.includes('NOTHING')) { result({ result: 'Nothing to change.' }); continue }
    await write_out('I will make the page.')
    out({ type: 'rate_limit_event', session_id, rate_limit_info: { status: 'allowed_warning', resetsAt: 1800000000, unifiedWindows: { five_hour: { utilization: 0.63, resetsAt: 1800000000 }, seven_day: { utilization: 0.56 } } } })
    out({ type: 'system', subtype: 'permission_denied', session_id, tool_name: 'WebFetch', message: 'No one can approve this' })
    await wait(Number(process.env.FAKE_WORK_MS ?? 50))
    write('index.html', resume && existsSync('half.txt') ? `resumed after ${readFileSync('half.txt', 'utf8')}` : '<h1>Hello</h1>')
    result({ result: 'The page is ready.' })
  }
}
