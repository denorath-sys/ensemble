// Creating, opening and removing projects.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appTest } from './harness.mjs'

await appTest('projects', async ({ launch, shot, chooseFolder, work, dataDir }) => {
  // 1. Create a project from the start screen.
  let { app, page } = await launch()
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), dataDir)
  await page.getByRole('heading', { name: 'What shall the team make?' }).waitFor()
  await shot('1-home')
  await page.getByLabel('What do you want to make?').fill('A calm puzzle game about guiding ships into a harbour')
  await page.getByLabel('Name').fill('Liman Işıkları')
  await chooseFolder(work)
  await page.getByRole('button', { name: 'Change…' }).click()
  await page.getByText(work, { exact: true }).waitFor()
  await page.getByText('Every step').click()
  await shot('2-new')
  await page.getByRole('button', { name: 'Create project' }).click()
  await page.locator('.timeline').getByText('Project created').waitFor()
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
  ;({ app, page } = await launch())
  await page.getByRole('button', { name: /Liman Işıkları/ }).click()
  await page.getByRole('button', { name: 'Asks you at every step' }).waitFor()
  await shot('3-board-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('4-board-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.getByRole('button', { name: 'Project settings' }).click()
  assert.equal(await page.getByLabel('Goal').inputValue(), 'A calm puzzle game about guiding ships into a harbour')
  assert.ok(await page.getByRole('radio', { name: /Every step/ }).isChecked())

  // 4. Change the goal and approval level.
  await page.getByLabel('Goal').fill('New goal')
  await page.getByRole('button', { name: 'Save goal' }).click()
  await page.getByRole('button', { name: 'Save goal' }).waitFor({ state: 'detached' })
  await page.getByText('Fully automatic').click()
  await page.getByRole('radio', { name: /Fully automatic/, checked: true }).waitFor()
  await page.getByRole('button', { name: 'Works on its own' }).waitFor()
  await shot('3b-settings')
  await page.keyboard.press('Escape')

  // 5. Open an existing folder: Ensemble asks first.
  const old = join(work, 'old-app')
  mkdirSync(old)
  writeFileSync(join(old, 'index.html'), '<p>hi</p>')
  await chooseFolder(old)
  await page.getByRole('button', { name: 'Open folder…' }).click()
  await page.getByRole('dialog').waitFor()
  assert.ok(!existsSync(join(old, '.git')))
  await shot('5-ask')
  await page.getByRole('button', { name: 'Start checkpoints' }).click()
  await page.getByText('Opened in Ensemble').waitFor()

  // 6. A moved folder is shown as missing, and removing it from the list keeps files.
  renameSync(path, `${path} moved`)
  await page.getByRole('button', { name: /Liman Işıkları/ }).click()
  await page.getByText('This folder was moved or deleted').waitFor()
  await page.getByRole('button', { name: /Liman Işıkları/ }).getByText('Folder not found').waitFor()
  await page.getByRole('button', { name: /old-app/ }).click()
  await page.getByRole('button', { name: 'Project settings' }).click()
  await page.getByRole('button', { name: 'Remove from list' }).click()
  await page.locator('dialog').getByRole('button', { name: 'Remove from list' }).click()
  await page.locator('.sidebar').getByRole('button', { name: /old-app/ }).waitFor({ state: 'detached' })
  assert.ok(existsSync(join(old, 'index.html')))

  // 7. The smallest window does not scroll sideways.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520))
  await page.getByRole('button', { name: /Liman Işıkları/ }).click()
  await page.waitForTimeout(300)
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('main, .stream, .column')].every((e) => e.scrollWidth <= e.clientWidth)))
  await shot('6-small')

  // 8. The app quits by itself when no agent is working.
  const program = app.process()
  const ended = new Promise((resolve) => program.once('exit', () => resolve(true)))
  program.kill('SIGTERM')
  assert.ok(await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve(false), process.env.CI ? 20_000 : 5000))]), 'the app did not quit')
})
