// Starts the built app with throwaway data, and stand-ins for the agent programs.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const shots = fileURLToPath(new URL('../../../e2e-output/', import.meta.url))
const fakes = fileURLToPath(new URL('../../../packages/adapters/test', import.meta.url))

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
    async launch(env = {}) {
      const app = await _electron.launch({
        executablePath: createRequire(import.meta.url)('electron'),
        // On Linux the keyring must be named; a test machine has no desktop that would choose it.
        args: [appDir, `--user-data-dir=${dataDir}`, ...(process.platform === 'linux' ? ['--password-store=gnome-libsecret'] : [])],
        env: { ...process.env, ENSEMBLE_FAKE_AGENTS: fakes, FAKE_CLAUDE_HOME: temp, ...env },
        timeout: 20_000
      })
      const page = await app.firstWindow()
      // The same size everywhere, also on small screens such as the test machines' (1024 wide).
      await page.setViewportSize({ width: 1180, height: 760 })
      page.setDefaultTimeout(process.env.CI ? 20_000 : 8_000)
      page.on('pageerror', (e) => problems.push(e.message))
      page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) })
      current = { app, page }
      return current
    },
    shot: async (file) => { await current?.page.screenshot({ path: join(shots, `${file}.png`) }) },
    chooseFolder: (path) => current.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
    }, path)
  }

  // A stuck app must never outlive the test.
  const kill = () => { try { current?.app.process().kill('SIGKILL') } catch { /* already gone */ } }
  const deadline = setTimeout(() => {
    console.error(`${name}: FAILED, took too long`)
    kill()
    rmSync(temp, { recursive: true, force: true })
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
    rmSync(temp, { recursive: true, force: true })
  }
}
