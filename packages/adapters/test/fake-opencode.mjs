#!/usr/bin/env node
import { serveAcp } from './fake-acp.mjs'
// With providers of its own in the settings, it offers their models and no others, as the policies ask.
const providers = Object.entries(JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? '{}').providers ?? {})
const own = providers.flatMap(([id, p]) => Object.keys(p.models).map((m) => `${id}/${m}`))
if (process.argv[2] === '--version') console.log('opencode v9.9.9')
else await serveAcp({ file: own.length ? 'local.txt' : 'opencode.txt', models: own.length ? own : ['paid/expensive', 'opencode/big-pickle', 'opencode/deepseek-v9-free'].slice(0, process.env.FAKE_PAID_ONLY ? 1 : 3) })
