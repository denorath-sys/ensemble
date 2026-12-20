#!/usr/bin/env node
import { serveAcp } from './fake-acp.mjs'
if (process.argv[2] === '--version') console.log('opencode v9.9.9')
else await serveAcp({ file: 'opencode.txt', models: ['paid/expensive', 'opencode/big-pickle', 'opencode/deepseek-v9-free'].slice(0, process.env.FAKE_PAID_ONLY ? 1 : 3) })
