import { request } from 'node:http'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Refusal, TeamServer, type TeamAccess, type TeamTools } from '../src'

const calls: unknown[][] = []
const record = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args]); return `${name} ok` }
const tools: TeamTools<string> = {
  postMessage: async (who, message) => {
    if (message.to === 'Nobody') throw new Refusal('There is no Nobody in the team.')
    if (message.to === 'Bug') throw new Error('secret detail')
    return record('post')(who, message)
  },
  readMessages: record('read'), listTasks: record('list'), handOffTask: record('hand'), askUser: record('ask'),
  extraTools: async () => [{
    name: 'sound_make', description: 'Makes a sound. COST WARNING.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
  }],
  useTool: async (who, name, args) => record('use')(who, name, args)
}
let server: TeamServer<string>
beforeEach(() => { calls.length = 0; server = new TeamServer(tools) })
afterEach(() => server.close())

async function connect({ url, token }: TeamAccess): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  return client
}
const call = async (client: Client, name: string, args = {}) => {
  const { content, isError } = await client.callTool({ name, arguments: args })
  return { text: (content as { text: string }[])[0]!.text, isError: isError === true }
}

it('offers the team tools and knows who is asking', async () => {
  const [coder, writer] = [await connect(await server.admit('coder')), await connect(await server.admit('writer'))]
  expect((await coder.listTools()).tools.map((t) => t.name)).toEqual(['ask_user', 'post_message', 'read_messages', 'list_tasks', 'hand_off_task'])
  expect(await call(coder, 'post_message', { to: 'Writer', text: ' hi ' })).toEqual({ text: 'post ok', isError: false })
  await call(writer, 'read_messages')
  await call(writer, 'list_tasks')
  await call(coder, 'hand_off_task', { to: 'Writer', title: 'Text', instructions: 'Write it' })
  await call(coder, 'ask_user', { question: 'Which colour?', options: ['Red', 'Blue'] })
  expect(calls).toEqual([
    ['post', 'coder', { to: 'Writer', text: 'hi' }], ['read', 'writer'], ['list', 'writer'],
    ['hand', 'coder', { to: 'Writer', title: 'Text', instructions: 'Write it', after: [] }],
    ['ask', 'coder', { question: 'Which colour?', options: ['Red', 'Blue'] }]
  ])
})

it('offers only what an agent can use', async () => {
  const names = async (team: boolean, ask: boolean) => (await (await connect(await server.admit('x', { team, ask }))).listTools()).tools.map((t) => t.name)
  expect(await names(false, true)).toEqual(['ask_user'])
  expect(await names(true, false)).not.toContain('ask_user')
})

it('explains a refusal, and hides what went wrong inside', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const client = await connect(await server.admit('coder'))
  expect(await call(client, 'post_message', { to: 'Nobody', text: 'x' })).toEqual({ text: 'There is no Nobody in the team.', isError: true })
  const bug = await call(client, 'post_message', { to: 'Bug', text: 'x' })
  expect(bug.isError).toBe(true)
  expect(bug.text).not.toContain('secret')
  expect(log).toHaveBeenCalledOnce()
  log.mockRestore()
  expect((await call(client, 'post_message', { to: 'Writer', text: '  ' })).isError).toBe(true)
  expect(calls).toEqual([])
})

it('lets nobody in without a valid key', async () => {
  const access = await server.admit('coder')
  const status = (headers: Record<string, string>, method = 'POST') => new Promise((resolve, reject) => {
    const req = request(access.url, { method, headers }, (res) => { res.resume(); resolve(res.statusCode) })
    req.once('error', reject).end(method === 'POST' ? '{}' : undefined)
  })
  const key = { authorization: `Bearer ${access.token}` }
  expect(await status({})).toBe(401)
  expect(await status({ authorization: 'Bearer wrong' })).toBe(401)
  expect(await status({ ...key, host: 'evil.example' })).toBe(403)
  expect(await status({ ...key, origin: 'https://evil.example' })).toBe(403)
  expect(await status(key, 'GET')).toBe(405)
  server.dismiss(access)
  expect(await status(key)).toBe(401)
  expect(new URL(access.url).hostname).toBe('127.0.0.1')
})

it('offers connector tools with their own schema, only where asked', async () => {
  const plain = await connect(await server.admit('Coder', { team: false, ask: false }))
  expect((await plain.listTools()).tools.map((t) => t.name)).toEqual([])
  const client = await connect(await server.admit('Coder', { team: false, ask: false, tools: true }))
  const [tool] = (await client.listTools()).tools
  expect(tool).toMatchObject({ name: 'sound_make', inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] } })
  expect(await call(client, 'sound_make', { text: 'door' })).toEqual({ text: 'use ok', isError: false })
  expect(calls).toEqual([['use', 'Coder', 'sound_make', { text: 'door' }]])
  expect((await call(client, 'sound_make', { volume: 3 })).isError).toBe(true)
  await plain.close()
  await client.close()
})
