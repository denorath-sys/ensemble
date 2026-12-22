// Stands in for any ACP agent in tests. Message shapes copied from OpenCode 2.6.6.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { demoFor, useTeam } from './fake-team.mjs'

const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)

export async function serveAcp({ file, signedIn = true, models = [], authMethods, onAuthenticate }) {
  const isSignedIn = () => (typeof signedIn === 'function' ? signedIn() : signedIn)
  const answers = new Map()
  let asked = 100
  const ask = (toolCall) => new Promise((resolve) => {
    const id = asked++
    answers.set(id, resolve)
    send({ id, method: 'session/request_permission', params: { sessionId: 's1', toolCall, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } })
  })
  const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } })
  const say = (text) => { for (const part of text.match(/.{1,5}/gs)) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } }) }
  const call = async (toolCallId, kind, title, path, work) => {
    const base = { toolCallId, kind, title, locations: [{ path }] }
    update({ sessionUpdate: 'tool_call', toolCallId, kind, title: kind, status: 'pending', locations: [] })
    const { outcome } = await ask({ ...base, status: 'pending' })
    const ok = outcome.optionId === 'yes'
    if (ok) { update({ sessionUpdate: 'tool_call_update', ...base, status: 'in_progress' }); work?.() }
    update({ sessionUpdate: 'tool_call_update', ...base, status: ok ? 'completed' : 'failed' })
    return ok
  }
  let model = models[0]
  let team
  let resumed = false
  let extra = []

  createInterface({ input: process.stdin }).on('line', async (line) => {
    const { id, method, params, result } = JSON.parse(line)
    if (!method) return answers.get(id)?.(result)
    if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentInfo: { name: 'Fake', version: '9.9.9' }, agentCapabilities: { mcpCapabilities: { http: true }, promptCapabilities: { image: true }, sessionCapabilities: { additionalDirectories: {} } }, ...(authMethods ? { authMethods } : {}) } })
    if (method === 'authenticate') { onAuthenticate?.(params.methodId); return send({ id, result: {} }) }
    if (method === 'session/new' && !isSignedIn()) return send({ id, error: { code: -32000, message: 'Authentication required' } })
    if (method === 'session/new' || method === 'session/resume') {
      resumed = method === 'session/resume'
      extra = params.additionalDirectories ?? []
      const server = params.mcpServers.find((s) => s.name === 'ensemble')
      if (server) team = { url: server.url, token: server.headers[0].value.replace('Bearer ', '') }
      send({ id, result: { ...(method === 'session/new' ? { sessionId: 's1' } : {}), configOptions: models.length ? [{ id: 'model', currentValue: model, options: models.map((value) => ({ value })) }] : [] } })
    }
    if (method === 'session/set_config_option') { model = params.value; send({ id, result: {} }) }
    if (method === 'session/prompt') {
      const prompt = params.prompt[0].text
      const demo = demoFor(prompt, 'acp')
      if (demo) {
        await useTeam((demo.team ?? []).map((t) => `TEAM ${t}`).join('\n'), team)
        for (const [name, body] of Object.entries(demo.files ?? {})) {
          const here = join(process.cwd(), name)
          await call(`f-${name}`, 'edit', 'write', here, () => writeFileSync(here, body))
        }
        await wait(Number(process.env[demo.talk ? 'FAKE_TALK_MS' : 'FAKE_WORK_MS'] ?? 20))
        say(demo.say)
        return send({ id, result: { stopReason: 'end_turn', usage: { inputTokens: 4, outputTokens: 2 } } })
      }
      if (prompt.includes('TALK')) {
        const here = join(process.cwd(), 'talk.txt')
        await call('c9', 'edit', 'write', here, () => writeFileSync(here, 'should not be here'))
        const seen = params.prompt.filter((p) => p.type === 'image').length
        // Reading an attached file is fine; anything else outside is not.
        const opened = []
        for (const dir of extra) opened.push(await call(`r-${dir}`, 'read', 'read', join(dir, 'x')), await call(`e-${dir}`, 'edit', 'write', join(dir, 'x')))
        await wait(Number(process.env.FAKE_TALK_MS ?? 30))
        say(`${resumed ? 'Again' : 'First'}, ${model ?? 'the agent'} says: ${prompt.slice(prompt.lastIndexOf('TALK') + 4).trim()}${seen ? ` [sees ${seen}, may ${opened.join()}]` : ''}`)
        return send({ id, result: { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } } })
      }
      say('Starting the work.')
      const here = join(process.cwd(), file)
      await call('c1', 'edit', 'write', here, () => writeFileSync(here, 'made by a fake'))
      if (prompt.includes('ECHO')) say(prompt)
      const answers = await useTeam(prompt, team)
      if (answers) say(answers)
      if (prompt.includes('OUTSIDE')) await call('c2', 'edit', 'write', '/etc/hosts')
      if (prompt.includes('ESCAPE')) {
        // A command that ignores the rules. Only the sandbox can stop it.
        await call('c3', 'execute', 'echo', process.cwd(), () => {
          try { writeFileSync(process.env.FAKE_ESCAPE, 'out'); say('Escaped!') } catch { say('Blocked.') }
        })
      }
      if (prompt.includes('SILENT') || process.env.FAKE_NEVER) {
        // Seen with Antigravity 1.6.1: after a refusal the turn just ends.
        await call('c4', 'edit', 'write', '/etc/hosts')
        return send({ id, result: { stopReason: 'end_turn' } })
      }
      if (process.env.FAKE_WORK_UNTIL) while (!existsSync(process.env.FAKE_WORK_UNTIL)) await wait(20) // A test says when.
      else await wait(Number(process.env.FAKE_WORK_MS ?? 20))
      if (!prompt.includes('ESCAPE')) say(`Finished with ${model ?? 'the default model'}.`)
      send({ id, result: { stopReason: prompt.includes('CANCEL') ? 'cancelled' : 'end_turn', usage: { inputTokens: 4, outputTokens: 2 } } })
    }
  })
}
