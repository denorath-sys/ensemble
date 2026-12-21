#!/usr/bin/env node
// An agent from the catalogue. It keeps its sign-in in its home folder, as real ones do.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveAcp } from './fake-acp.mjs'

const marker = join(process.env.HOME, '.fake-signed-in')
if (process.argv.includes('--login')) {
  console.error('Open https://example.com/login?code=1 to sign in')
  writeFileSync(marker, 'yes')
} else {
  await serveAcp({
    file: 'catalog.txt',
    signedIn: () => existsSync(marker),
    authMethods: process.env.FAKE_KEY_ONLY
      ? [{ id: 'key', type: 'env_var', vars: [{ name: 'FAKE_KEY' }] }]
      : [{ id: 'key', type: 'env_var', vars: [{ name: 'FAKE_KEY' }] }, process.env.FAKE_TERMINAL
        ? { id: 'login', type: 'terminal', args: ['--login'], env: { PATH: '/nowhere' } }
        : { id: 'login', name: 'Sign in' }],
    onAuthenticate: () => { console.error('Opening https://example.com/login'); writeFileSync(marker, 'yes') }
  })
}
