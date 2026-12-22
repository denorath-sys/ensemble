#!/usr/bin/env node
// Stands in for the Codex CLI in tests. Message shapes copied from codex-cli 0.179.0.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { demoFor, useTeam } from './fake-team.mjs'

const args = process.argv.slice(2)
const marker = join(process.env.FAKE_CLAUDE_HOME ?? process.cwd(), 'codex-signed-in')
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)

if (args[0] === '--version') console.log('codex-cli 9.9.9')
else if (args.join(' ') === 'login status') {
  console.error(existsSync(marker) ? 'Logged in using ChatGPT' : 'Not logged in')
  process.exitCode = existsSync(marker) ? 0 : 1
} else if (args[0] === 'login') {
  console.error('If your browser did not open, navigate to this URL to authenticate:\n\nhttps://auth.openai.com/oauth/authorize?fake=1\n')
  await wait(Number(process.env.FAKE_LOGIN_MS ?? 200))
  writeFileSync(marker, '')
} else {
  let thread, team, resumed = false
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialize') send({ id, result: { userAgent: 'fake' } })
    if (method === 'account/rateLimits/read') {
      send({ id, result: { rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: null } } } })
    }
    if (method === 'thread/start' || method === 'thread/resume') {
      if (params.sandbox !== 'read-only') throw new Error('would mark the folder as trusted')
      thread = params.threadId ?? 'thread-1'
      resumed = method === 'thread/resume'
      const server = params.config?.mcp_servers.ensemble
      if (server) team = { url: server.url, token: process.env[server.bearer_token_env_var] }
      send({ id, result: { model: 'fake-gpt', thread: { id: thread, cliVersion: '9.9.9' } } })
    }
    if (method === 'turn/start') {
      const prompt = params.input[0].text
      const turn = { id: 'turn-1', status: 'inProgress', error: null }
      const item = (item) => {
        send({ method: 'item/started', params: { threadId: thread, turnId: 'turn-1', item: { ...item, status: 'inProgress' } } })
        send({ method: 'item/completed', params: { threadId: thread, turnId: 'turn-1', item: { status: 'completed', ...item } } })
      }
      send({ id, result: { turn } })
      const write_out = (id, text) => {
        for (const delta of text.match(/\S+\s*/g) ?? []) send({ method: 'item/agentMessage/delta', params: { threadId: thread, turnId: 'turn-1', itemId: id, delta } })
        item({ type: 'agentMessage', id, text })
      }
      const demo = demoFor(prompt, 'codex')
      if (demo) {
        await useTeam((demo.team ?? []).map((t) => `TEAM ${t}`).join('\n'), team)
        for (const [name, body] of Object.entries(demo.files ?? {})) {
          const path = join(process.cwd(), name)
          writeFileSync(path, body)
          item({ type: 'fileChange', id: `f-${name}`, changes: [{ path, kind: 'add', diff: '' }] })
        }
        await wait(Number(process.env[demo.talk ? 'FAKE_TALK_MS' : 'FAKE_WORK_MS'] ?? 20))
        write_out('i9', demo.say)
        send({ method: 'turn/completed', params: { threadId: thread, turn: { ...turn, status: 'completed' } } })
        continue
      }
      if (prompt.includes('FAIL')) {
        send({ method: 'turn/completed', params: { threadId: thread, turn: { ...turn, status: 'failed', error: { message: 'You hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' } } } })
        continue
      }
      if (prompt.includes('TALK')) {
        if (params.sandboxPolicy.type !== 'readOnly') writeFileSync(join(process.cwd(), 'talk.txt'), 'should not be here')
        await wait(Number(process.env.FAKE_TALK_MS ?? 30))
        const seen = params.input.filter((i) => i.type === 'localImage').length
        write_out('i9', `${resumed ? 'Again' : 'First'}, Codex says: ${prompt.slice(prompt.lastIndexOf('TALK') + 4).trim()}${seen ? ` [sees ${seen}]` : ''}`)
        send({ method: 'turn/completed', params: { threadId: thread, turn: { ...turn, status: 'completed' } } })
        continue
      }
      const answers = await useTeam(prompt, team)
      if (answers) item({ type: 'agentMessage', id: 'i0', text: answers })
      const path = join(process.cwd(), 'codex.txt')
      writeFileSync(path, params.sandboxPolicy.type)
      item({ type: 'fileChange', id: 'i1', changes: [{ path, kind: 'add', diff: '' }] })
      item({ type: 'commandExecution', id: 'i2', command: 'npm test', status: 'failed' })
      send({ method: 'item/completed', params: { threadId: 'someone-else', item: { type: 'agentMessage', id: 'x', text: 'not mine' } } })
      await wait(Number(process.env.FAKE_WORK_MS ?? 20))
      write_out('i3', 'Codex is done.')
      send({ method: 'thread/tokenUsage/updated', params: { threadId: thread, tokenUsage: { total: { inputTokens: 7, outputTokens: 3 } } } })
      send({ method: 'turn/completed', params: { threadId: thread, turn: { ...turn, status: 'completed' } } })
    }
  }
}
