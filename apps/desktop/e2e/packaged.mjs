// Opens the packaged app (not the dev build) with a throwaway data folder and looks at its screens.
// The packaged app takes no test switches and cannot be driven through Node's inspector, so the window is reached over the DevTools protocol.
// Usage: node apps/desktop/e2e/packaged.mjs <path to the app's executable> <folder for screenshots>
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const [exe, shots] = process.argv.slice(2)
mkdirSync(shots, { recursive: true })
const dataDir = mkdtempSync(join(tmpdir(), 'ensemble-packaged-'))
const port = 9300 + Math.floor(Math.random() * 500)
const app = spawn(exe, [`--user-data-dir=${dataDir}`, `--remote-debugging-port=${port}`], { stdio: 'ignore' })
let browser
try {
  for (let i = 0; i < 60 && !browser; i++) {
    await new Promise((r) => setTimeout(r, 500))
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined)
  }
  if (!browser) throw new Error('The app did not open.')
  let page
  for (let i = 0; i < 40 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith('devtools'))
    if (!page) await new Promise((r) => setTimeout(r, 250))
  }
  const errors = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.getByRole('heading', { name: 'What shall the team make?' }).waitFor({ timeout: 15_000 }).catch(async (e) => {
    await page.screenshot({ path: join(shots, 'packaged-0-failed.png') })
    console.log('url:', page.url(), '\ntext:', (await page.locator('body').innerText()).slice(0, 800), '\nerrors:', errors)
    throw e
  })
  await page.setViewportSize({ width: 1180, height: 760 }).catch(() => {})
  await page.screenshot({ path: join(shots, 'packaged-1-home.png') })
  await page.locator('.sidebar').getByRole('button', { name: 'Agents' }).click()
  await page.getByRole('tab', { name: 'Your agents' }).waitFor()
  await page.getByText('Claude Code').first().waitFor()
  await page.waitForTimeout(1500)
  await page.screenshot({ path: join(shots, 'packaged-2-agents.png') })
  await page.getByRole('tab', { name: 'Paid tools' }).click()
  await page.getByRole('button', { name: /Sign in with ElevenLabs/ }).waitFor()
  await page.screenshot({ path: join(shots, 'packaged-3-paid.png') })
  const notReady = await page.getByText(/not ready/i).count()
  if (notReady) throw new Error('ElevenLabs sign-in says it is not ready.')
  console.log('packaged: passed')
} finally {
  await browser?.close().catch(() => {})
  app.kill()
  await new Promise((r) => setTimeout(r, 1000))
  rmSync(dataDir, { recursive: true, force: true })
}
