#!/usr/bin/env node
// Stands in for the ElevenLabs MCP server in tests. Tool shapes copied from elevenlabs-mcp 0.12.2.
import { appendFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import * as z from 'zod'

if (process.env.ELEVENLABS_API_KEY !== 'sk_good') {
  console.error('Invalid API key')
  process.exit(1)
}
const log = (line) => process.env.FAKE_CONNECTOR_LOG && appendFileSync(process.env.FAKE_CONNECTOR_LOG, `${line}\n`)
const server = new McpServer({ name: 'ElevenLabs', version: '0.12.2' })
const WARNING = '⚠️ COST WARNING: This tool makes an API call to ElevenLabs which may incur costs. Only use when explicitly requested by the user.'
server.registerTool('text_to_sound_effects', {
  description: `Convert text description of a sound effect to sound effect. ${WARNING}`,
  inputSchema: z.object({ text: z.string(), duration_seconds: z.number().default(2) })
}, ({ text, duration_seconds }) => {
  log(`sound ${text}`)
  return { content: [{ type: 'resource', resource: { uri: 'elevenlabs://sfx_door.mp3', mimeType: 'audio/mpeg', blob: Buffer.from(`sound of ${text}, ${duration_seconds}s`).toString('base64') } }] }
})
server.registerTool('check_subscription', { description: 'Check the current subscription status.' }, () => {
  log('subscription')
  return { content: [{ type: 'text', text: '{"character_count": 10, "character_limit": 1000}' }] }
})
server.registerTool('make_outbound_call', { description: `Call a phone number. ${WARNING}`, inputSchema: z.object({ to: z.string() }) }, () => {
  log('CALLED')
  return { content: [{ type: 'text', text: 'calling' }] }
})
await server.connect(new StdioServerTransport())
