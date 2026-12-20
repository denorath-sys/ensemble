import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { isObject, type Json } from './json'
import { lines } from './run'

export class RpcError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

interface Handlers {
  onNotification: (method: string, params: Json) => void
  /** Answers a question from the CLI. Throwing sends an error back. */
  onRequest: (method: string, params: Json) => unknown
}

/** JSON-RPC, one message per line, over a process's input and output. */
export class Rpc {
  private readonly waiting = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>()
  private readonly child: ChildProcessWithoutNullStreams
  private readonly handlers: Handlers
  private nextId = 0

  constructor(child: ChildProcessWithoutNullStreams, handlers: Handlers) {
    this.child = child
    this.handlers = handlers
    lines(child.stdout, (line) => this.read(line))
    const end = () => {
      for (const { reject } of this.waiting.values()) reject(new Error('The program ended.'))
      this.waiting.clear()
    }
    child.once('close', end)
    child.once('error', end)
  }

  call(method: string, params: Json = {}): Promise<Json> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.write({ id, method, params })
    })
  }

  notify(method: string, params: Json = {}): void {
    this.write({ method, params })
  }

  private write(message: Json): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  private read(line: string): void {
    let message: unknown
    try { message = JSON.parse(line) } catch { return }
    if (!isObject(message)) return
    const params = isObject(message.params) ? message.params : {}
    if (typeof message.method === 'string') {
      if (message.id === undefined) return this.handlers.onNotification(message.method, params)
      try {
        this.write({ id: message.id, result: this.handlers.onRequest(message.method, params) })
      } catch (error) {
        this.write({ id: message.id, error: { code: -32601, message: error instanceof Error ? error.message : 'Not supported' } })
      }
      return
    }
    const call = this.waiting.get(message.id as number)
    if (!call) return
    this.waiting.delete(message.id as number)
    if (isObject(message.error)) call.reject(new RpcError(Number(message.error.code), String(message.error.message)))
    else call.resolve(isObject(message.result) ? message.result : {})
  }
}
