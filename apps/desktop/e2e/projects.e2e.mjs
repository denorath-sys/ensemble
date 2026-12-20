// Drives the built app like a user would. Uses throwaway data and project folders.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const shots = fileURLToPath(new URL('../../../e2e-output/', import.meta.url))
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'ensemble-e2e-')))
const dataDir = join(temp, 'data')
const work = join(temp, 'work')
mkdirSync(work)
mkdirSync(shots, { recursive: true })

const problems = []
async function launch() {
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [appDir, `--user-data-dir=${dataDir}`],
    timeout: 20_000
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8_000)
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) })
  return { app, page }
}
const answerFolderDialog = (app, path) => app.evaluate(({ dialog }, p) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
}, path)

let current
try {
  // 1. Create a project.
  current = await launch()
  let { app, page } = current
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), dataDir)
  await page.getByRole('heading', { name: 'Start your first project' }).waitFor()
  await page.screenshot({ path: join(shots, '1-home.png') })
  await page.getByRole('button', { name: 'New project' }).first().click()
  await page.getByLabel('Name').fill('Liman Işıkları')
  await page.getByLabel('What do you want to make?').fill('A calm puzzle game about guiding ships into a harbour')
  await answerFolderDialog(app, work)
  await page.getByRole('button', { name: 'Change…' }).click()
  await page.getByText(work, { exact: true }).waitFor()
  await page.getByText('Every step').click()
  await page.screenshot({ path: join(shots, '2-new.png') })
  await page.getByRole('button', { name: 'Create project' }).click()
  await page.getByText('Project created').waitFor()
  const path = join(work, 'Liman Işıkları')
  assert.equal(execFileSync('git', ['log', '--format=%s'], { cwd: path, encoding: 'utf8' }).trim(), 'Project created')

  // 2. The same name again is refused with a readable message.
  await page.getByRole('button', { name: 'New project' }).click()
  await page.getByLabel('Name').fill('Liman Işıkları')
  await page.getByRole('button', { name: 'Change…' }).click()
  await page.getByText(work, { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Create project' }).click()
  await page.getByRole('alert').getByText('There is already a folder').waitFor()

  // 3. Quit and reopen: everything is still there.
  await app.close()
  ;({ app, page } = current = await launch())
  await page.getByRole('button', { name: /Liman Işıkları/ }).click()
  assert.equal(await page.getByLabel('Goal').inputValue(), 'A calm puzzle game about guiding ships into a harbour')
  assert.ok(await page.getByRole('radio', { name: /Every step/ }).isChecked())
  await page.screenshot({ path: join(shots, '3-board-light.png') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: join(shots, '4-board-dark.png') })
  await page.emulateMedia({ colorScheme: 'light' })

  // 4. Change the goal and approval level.
  await page.getByLabel('Goal').fill('New goal')
  await page.getByRole('button', { name: 'Save goal' }).click()
  await page.getByRole('button', { name: 'Save goal' }).waitFor({ state: 'detached' })
  await page.getByText('Fully automatic').click()
  await page.getByRole('radio', { name: /Fully automatic/, checked: true }).waitFor()

  // 5. Open an existing folder: Ensemble asks first.
  const old = join(work, 'old-app')
  mkdirSync(old)
  writeFileSync(join(old, 'index.html'), '<p>hi</p>')
  await answerFolderDialog(app, old)
  await page.getByRole('button', { name: 'Open folder…' }).click()
  await page.getByRole('dialog').waitFor()
  assert.ok(!existsSync(join(old, '.git')))
  await page.screenshot({ path: join(shots, '5-ask.png') })
  await page.getByRole('button', { name: 'Start checkpoints' }).click()
  await page.getByText('Opened in Ensemble').waitFor()

  // 6. A moved folder is shown as missing, and removing it from the list keeps files.
  renameSync(path, `${path} moved`)
  await page.getByRole('button', { name: /Liman Işıkları/ }).click()
  await page.getByText('This folder was moved or deleted').waitFor()
  await page.getByRole('button', { name: /old-app/ }).click()
  await page.getByRole('button', { name: 'Remove from list' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove from list' }).click()
  await page.getByRole('button', { name: /old-app/ }).waitFor({ state: 'detached' })
  assert.ok(existsSync(join(old, 'index.html')))

  // 7. The smallest window does not scroll sideways.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520))
  await page.getByRole('button', { name: /Liman Işıkları/ }).click()
  await page.waitForTimeout(300)
  assert.ok(await page.evaluate(() => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth))
  await page.screenshot({ path: join(shots, '6-small.png') })

  assert.deepEqual(problems, [])
  console.log('App test passed')
} catch (error) {
  await current?.page.screenshot({ path: join(shots, 'failure.png') }).catch(() => {})
  console.error(error, problems)
  process.exitCode = 1
} finally {
  await current?.app.close().catch(() => {})
  rmSync(temp, { recursive: true, force: true })
}
