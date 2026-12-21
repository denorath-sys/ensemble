import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UNSAFE_ENV } from './catalog'
import { list, object, text, type Json } from './json'
import { killTree, spawnCli } from './process'
import { Rpc, RpcError } from './rpc'
import type { SignIn } from './types'

// Signing in through the protocol itself, for agents Ensemble has no own knowledge of.
// https://agentclientprotocol.com/protocol/authentication

export interface Launch { file: string; args: string[]; env: Record<string, string> }

export interface Account {
  signedIn: boolean
  /** Ways to sign in that Ensemble can offer, best first. */
  methods: AuthMethod[]
  /** The agent can only be used with a key that bills per use. */
  keyOnly: boolean
}

interface AuthMethod { id: string; type: 'agent' | 'terminal'; args: string[]; env: Record<string, string> }

const CHECK_TIME = 30_000
const HELLO = {
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true } },
  clientInfo: { name: 'ensemble', title: 'Ensemble', version: '0.1.0' }
}

/** Starts the agent, asks whether it can work, and ends it again. Nothing is sent to a model. */
export async function checkAccount(launch: Launch): Promise<Account> {
  const { rpc, child, stop } = start(launch)
  const timer = setTimeout(stop, CHECK_TIME)
  const empty = await mkdtemp(join(tmpdir(), 'ensemble-check-'))
  try {
    const hello = await rpc.call('initialize', HELLO)
    const all = list(hello.authMethods)
    const methods = usable(all)
    const keyOnly = all.length > 0 && methods.length === 0
    let signedIn: boolean
    if (object(object(hello.agentCapabilities).auth).status !== undefined && object(object(hello.agentCapabilities).auth).status !== null) {
      const state = text((await rpc.call('auth/status', {})).state)
      signedIn = state === 'authenticated' || (state === 'unknown' && await opens(rpc, empty))
    } else {
      signedIn = all.length === 0 || await opens(rpc, empty)
    }
    return { signedIn, methods, keyOnly }
  } finally {
    clearTimeout(timer)
    stop()
    await new Promise((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve(null) : child.once('close', resolve)))
    await rm(empty, { recursive: true, force: true })
  }
}

/** A session can be opened only when signed in. Opening one uses nothing from the plan. */
async function opens(rpc: Rpc, cwd: string): Promise<boolean> {
  try {
    await rpc.call('session/new', { cwd, mcpServers: [] })
    return true
  } catch (error) {
    if (error instanceof RpcError && error.code === -32000) return false
    throw error
  }
}

/** Runs the sign-in the agent offers. The agent opens the provider's page itself. */
export async function signInThrough(launch: Launch, method: AuthMethod): Promise<SignIn> {
  let gotUrl: (url: string | null) => void = () => {}
  const url = new Promise<string | null>((resolve) => { gotUrl = resolve })
  const watch = (stream: NodeJS.ReadableStream) => {
    let seen = ''
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => {
      seen = (seen + chunk).slice(-8000)
      const match = /https:\/\/\S+(?=\s)/.exec(seen)
      if (match) gotUrl(match[0])
    })
  }
  if (method.type === 'terminal') {
    const child = spawnCli(launch.file, [...launch.args, ...method.args], { env: { ...process.env, ...launch.env, ...method.env } })
    child.stdin.end()
    watch(child.stdout)
    watch(child.stderr)
    const done = new Promise<void>((resolve) => { child.once('close', () => resolve()); child.once('error', () => resolve()) })
    void done.then(() => gotUrl(null))
    return { url, done, cancel: () => killTree(child) }
  }
  const { rpc, child, stop } = start(launch)
  watch(child.stderr)
  const done = (async () => {
    try {
      await rpc.call('initialize', HELLO)
      await rpc.call('authenticate', { methodId: method.id })
    } catch { /* The check afterwards tells. */ } finally {
      // The answer can come before the agent's last lines on stderr are read, and a sign-in address may be in them.
      const drained = new Promise<void>((resolve) => { child.stderr.once('close', () => resolve()); setTimeout(resolve, 1000).unref() })
      stop()
      await drained
      gotUrl(null)
    }
  })()
  return { url, done, cancel: stop }
}

function start(launch: Launch) {
  const child = spawnCli(launch.file, launch.args, { env: { ...process.env, ...launch.env } })
  child.stderr.resume()
  const rpc = new Rpc(child, {
    onNotification: () => {},
    onRequest: () => { throw new Error('Not supported') }
  })
  return { rpc, child, stop: () => killTree(child, 1000) }
}

/** Keys are left out: they bill per use, and the user's plans come first. */
function usable(methods: Json[]): AuthMethod[] {
  const found = methods.flatMap((m): AuthMethod[] => {
    const id = text(m.id)
    const type = text(m.type) ?? 'agent'
    if (!id || (type !== 'agent' && type !== 'terminal')) return []
    // Seen both as an object and as a list of names and values.
    const pairs = Array.isArray(m.env) ? m.env.map((e) => [text(object(e).name), text(object(e).value)]) : Object.entries(object(m.env))
    const env = Object.fromEntries(pairs.filter(([k, v]) => typeof k === 'string' && typeof v === 'string' && !UNSAFE_ENV.test(k))) as Record<string, string>
    const args = Array.isArray(m.args) ? m.args.filter((a): a is string => typeof a === 'string') : []
    return [{ id, type, args, env }]
  })
  // The agent's own flow needs no terminal, so it is tried first.
  return found.sort((a, b) => (a.type === b.type ? 0 : a.type === 'agent' ? -1 : 1))
}
