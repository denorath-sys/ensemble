#!/usr/bin/env node
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveAcp } from './fake-acp.mjs'
const command = process.argv.slice(2).join(' ')
const marker = join(process.env.FAKE_CLAUDE_HOME ?? process.cwd(), 'agy-signed-in')
if (command === '--version') console.log('9.9.9')
else if (command === 'login --status') process.exitCode = existsSync(marker) ? 0 : 1
else if (command === 'usage --json') {
  console.log(JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.75, reset_time: '2027-01-15T08:00:00Z' }] }] } } }))
} else if (command === 'login') {
  console.log('Opening your browser…\n\n  https://accounts.google.com/o/oauth2/auth?fake=1\n')
  await new Promise((r) => setTimeout(r, Number(process.env.FAKE_LOGIN_MS ?? 200)))
  writeFileSync(marker, '')
} else await serveAcp({ file: 'agy.txt', signedIn: existsSync(marker) })
