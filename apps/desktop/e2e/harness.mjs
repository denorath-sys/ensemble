import { spawnSync } from 'node:child_process'
// Starts the built app with throwaway data, and stand-ins for the agent programs.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

// No separator at the end: on Windows a final \ would escape the closing quote of the argument.
const appDir = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
const shots = fileURLToPath(new URL('../../../e2e-output/', import.meta.url))
const fakes = fileURLToPath(new URL('../../../packages/adapters/test', import.meta.url))

/** Windows may hold the app's files for a while after it quits. A leftover temporary folder is no failure. */
function removeTempFolder(temp) {
  try { rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch (error) { console.warn(`Could not remove ${temp}: ${error.code}`) }
}

export async function appTest(name, steps, limitMs = process.env.CI ? 150_000 : 50_000) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'ensemble-e2e-')))
  const dataDir = join(temp, 'data')
  const work = join(temp, 'work')
  mkdirSync(work)
  mkdirSync(shots, { recursive: true })
  const problems = []
  let current

  const t = {
    work, dataDir,
    async launch(env = {}, extraArgs = []) {
      const app = await _electron.launch({
        executablePath: createRequire(import.meta.url)('electron'),
        args: [appDir, `--user-data-dir=${dataDir}`, ...extraArgs],
        env: { ...process.env, ENSEMBLE_FAKE_AGENTS: fakes, FAKE_CLAUDE_HOME: temp, ...env },
        timeout: process.env.CI ? 90_000 : 20_000
      })
      const page = await app.firstWindow()
      // The same size everywhere, also on small screens such as the test machines' (1024 wide).
      await page.setViewportSize({ width: 1180, height: 760 })
      page.setDefaultTimeout(process.env.CI ? 20_000 : 8_000)
      page.on('pageerror', (e) => problems.push(e.message))
      page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) })
      current = { app, page, pid: app.process().pid }
      return current
    },
    shot: async (file) => { await current?.page.screenshot({ path: join(shots, `${file}.png`) }) },
    chooseFolder: (path) => current.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
    }, path)
  }

  // A stuck app must never outlive the test.
  // On Windows the app's own child processes must be ended too, or they keep the test waiting.
  const kill = () => {
    const pid = current?.pid
    if (!pid) return
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
    else try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
  }
  const deadline = setTimeout(() => {
    console.error(`${name}: FAILED, took too long`)
    kill()
    removeTempFolder(temp)
    process.exit(1)
  }, limitMs)

  try {
    await steps(t)
    assert.deepEqual(problems, [])
    console.log(`${name}: passed`)
  } catch (error) {
    await t.shot(`failure-${name}`).catch(() => {})
    console.error(`${name}: FAILED`, error, problems)
    process.exitCode = 1
  } finally {
    await Promise.race([current?.app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))])
    kill()
    clearTimeout(deadline)
    removeTempFolder(temp)
  }
  // Each test is its own process. Nothing left open may keep it running.
  process.exit(process.exitCode ?? 0)
}
