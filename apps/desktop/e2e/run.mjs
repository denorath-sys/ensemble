// Runs the app tests side by side. Each one has its own data folder.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const names = process.argv.length > 2 ? process.argv.slice(2) : ['projects', 'agent', 'team', 'manager', 'extras', 'chat']
const codes = await Promise.all(names.map((name) => new Promise((resolve) => {
  spawn(process.execPath, [fileURLToPath(new URL(`./${name}.e2e.mjs`, import.meta.url))], { stdio: 'inherit' }).on('close', resolve)
})))
process.exitCode = codes.every((c) => c === 0) ? 0 : 1
