// A stand-in for ElevenLabs' hosted MCP server and its OAuth sign-in, shaped like the real ones
// (checked 2026-12-21). It signs in at once, as if the user had approved in the browser.
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node'
import { fromJsonSchema, McpServer } from '@modelcontextprotocol/server'

export const CLIENT_ID = 'https://ensemble.example/oauth/client.json'

/** Starts it. `log` collects what it was asked, so tests can check that nothing was charged. */
export async function startHosted({ deny = false } = {}) {
  const codes = new Map() // code → challenge
  const tokens = new Set()
  const log = []
  let runs = 0
  const http = createServer(async (req, res) => {
    const url = new URL(req.url, base)
    const json = (status, body, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return json(200, { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ['header'] })
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return json(200, {
        issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
        client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true
      })
    }
    if (url.pathname === '/authorize') {
      const q = url.searchParams
      log.push(`authorize ${q.get('client_id')} ${q.get('scope')}`)
      const back = new URL(q.get('redirect_uri'))
      if (q.get('client_id') !== CLIENT_ID || back.hostname !== '127.0.0.1' || q.get('code_challenge_method') !== 'S256') return json(400, { error: 'invalid_request' })
      back.searchParams.set('state', q.get('state'))
      if (deny) back.searchParams.set('error', 'access_denied')
      else {
        const code = randomBytes(8).toString('hex')
        codes.set(code, q.get('code_challenge'))
        back.searchParams.set('code', code)
        back.searchParams.set('iss', base)
      }
      return res.writeHead(302, { location: back.href }).end()
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const form = new URLSearchParams(await text(req))
      const challenge = codes.get(form.get('code'))
      const verified = challenge && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === challenge
      if (form.get('grant_type') !== 'authorization_code' || form.get('client_id') !== CLIENT_ID || !verified) return json(400, { error: 'invalid_grant' })
      codes.delete(form.get('code'))
      const token = `at_${randomBytes(8).toString('hex')}`
      tokens.add(token)
      return json(200, { access_token: token, token_type: 'Bearer', expires_in: 3600, refresh_token: 'rt_1', scope: form.get('scope') ?? '' })
    }
    if (url.pathname.startsWith('/files/')) return res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(`sound ${url.pathname.slice(7)}`)
    if (url.pathname === '/mcp') {
      if (!tokens.has(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1])) {
        return json(401, { detail: 'OAuth bearer token required for the hosted MCP.' }, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` })
      }
      const server = tools()
      const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.once('close', () => { void server.close() })
      await server.connect(transport)
      return transport.handleRequest(req, res)
    }
    res.writeHead(404).end()
  })

  const reply = (body) => ({ content: [{ type: 'text', text: JSON.stringify(body) }] })
  const schema = (properties, required) => fromJsonSchema({ type: 'object', properties, required, additionalProperties: false })
  const generate = {
    prompt: { type: 'string' }, estimate_only: { type: 'boolean' }, flow_id: { type: 'string' }, view_state_id: { type: 'string' },
    generations_count: { type: 'integer' }, model_id: { type: 'string' }
  }
  function tools() {
    const server = new McpServer({ name: 'fake-elevenlabs', version: '1.0.0' })
    server.registerTool('creative_generate_in_flow', {
      description: 'Generate sound effects, music, an image, video or speech.',
      inputSchema: schema({ ...generate, node_type: { type: 'string', enum: ['image-generation', 'video-generation', 'tts', 'sfx', 'music'] } }, ['prompt', 'node_type', 'model_id'])
    }, (args) => {
      if (args.estimate_only) { log.push(`estimate ${args.prompt}`); return reply({ estimate: { total_credits: 40.4, needs_confirmation: false } }) }
      log.push(`generate ${args.node_type} ${args.prompt}`)
      runs = 0
      return reply({ flow_id: 'flow1', node_id: 'n1', session_ids: ['s1'], url: 'https://elevenlabs.io/app/flows/flow1' })
    })
    server.registerTool('creative_list_voices', { description: 'List voices.', inputSchema: schema({}, []) }, () => reply({ voices: [{ voice_id: 'v1', name: 'Arthur' }] }))
    server.registerTool('creative_delete_brand_kit', { description: 'Delete a brand kit.', inputSchema: schema({}, []) }, () => reply({ ok: true }))
    server.registerTool('creative_get_flow_run_status', {
      description: 'Check a run.', inputSchema: schema({ flow_id: { type: 'string' }, session_ids: { type: 'array', items: { type: 'string' } } }, ['flow_id', 'session_ids'])
    }, () => {
      runs += 1
      if (runs < 2) return reply({ all_completed: false, has_failures: false, poll_after_seconds: 0.05 })
      return reply({
        all_completed: true, has_failures: false,
        generation_links: [{ generation_id: 'g1', kind: 'audio', download_url: `${base}/files/content.mp3?Expires=1&Signature=x` }],
        generations: [{ id: 'g1', status: 'completed', price: { credits: 39.9 } }]
      })
    })
    return server
  }

  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${http.address().port}`
  return { url: `${base}/mcp`, base, log, close: () => { http.closeAllConnections(); http.close() } }
}

function text(req) {
  return new Promise((resolve) => { let s = ''; req.on('data', (d) => { s += d }); req.on('end', () => resolve(s)) })
}

// Run on its own, for the app test: prints where it listens.
if (import.meta.url === `file://${process.argv[1]}`) {
  const hosted = await startHosted()
  console.log(JSON.stringify({ url: hosted.url, base: hosted.base }))
}
