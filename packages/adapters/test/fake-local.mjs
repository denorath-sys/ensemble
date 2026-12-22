// Stands in for LM Studio's and Ollama's servers. Replies follow their documentation (December 2026).
import { createServer } from 'node:http'

export const QWEN = {
  type: 'llm', key: 'qwen/qwen3-8b', display_name: 'Qwen3 8B', size_bytes: 5e9, max_context_length: 40960,
  loaded_instances: [], capabilities: { vision: false, trained_for_tool_use: true }
}
export const TALKER = {
  type: 'llm', key: 'tiny/talker', display_name: 'Tiny Talker', size_bytes: 1e9, max_context_length: 32768,
  loaded_instances: [], capabilities: { vision: false, trained_for_tool_use: false }
}
const EMBEDDING = { type: 'embedding', key: 'nomic', display_name: 'Nomic', size_bytes: 1, loaded_instances: [], max_context_length: 2048 }

async function serve(answer) {
  const calls = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = raw ? JSON.parse(raw) : null
    calls.push({ path: req.url, body })
    const reply = await answer(req.url, body)
    res.writeHead(reply ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify(reply ?? {}))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => { server.closeAllConnections(); server.close() } }
}

/** `on: false` is LM Studio with its server off, until fake-lms turns it on. */
export function startLmStudio({ on = true, models = [structuredClone(QWEN), structuredClone(TALKER), EMBEDDING], loadMs = 0 } = {}) {
  return serve(async (path, body) => {
    if (path === '/turn-on') { on = true; return { ok: true } }
    if (!on) return null
    if (path === '/api/v1/models') return { models }
    const model = models.find((m) => m.key === body?.model || m.loaded_instances.some((i) => i.id === body?.instance_id))
    if (path === '/api/v1/models/load' && model) {
      await new Promise((resolve) => setTimeout(resolve, loadMs))
      const id = model.loaded_instances.length ? `${model.key}:2` : model.key
      model.loaded_instances.push({ id, config: { context_length: body.context_length } })
      return { type: 'llm', instance_id: id, status: 'loaded' }
    }
    if (path === '/api/v1/models/unload' && model) {
      model.loaded_instances = model.loaded_instances.filter((i) => i.id !== body.instance_id)
      return { instance_id: body.instance_id }
    }
    return null
  })
}

export function startOllama({ context = 32768 } = {}) {
  return serve(async (path, body) => {
    if (path === '/api/tags') return { models: [
      { name: 'gemma4:latest', model: 'gemma4:latest', size: 3e9 },
      { name: 'big:cloud', model: 'big:cloud', size: 300, remote_host: 'https://ollama.com', remote_model: 'big' },
      { name: 'huge:120b-cloud', model: 'huge:120b-cloud', size: 300 },
      { name: 'embed:latest', model: 'embed:latest', size: 1e8 }
    ] }
    if (path === '/api/show') return { capabilities: body.model.startsWith('embed') ? ['embedding'] : ['completion', 'tools'], model_info: { 'gemma4.context_length': 131072 } }
    if (path === '/api/generate') return { done: true }
    if (path === '/api/ps') return { models: [{ name: 'gemma4:latest', context_length: context }] }
    return null
  })
}
