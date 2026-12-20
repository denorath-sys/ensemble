// Connecting an agent and giving it work, with a stand-in CLI: no account, no usage.
import assert from 'node:assert/strict'
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appTest } from './harness.mjs'

await appTest('agent', async ({ launch, shot, chooseFolder, work, dataDir }) => {
  const slow = { FAKE_WORK_MS: '700', FAKE_LOGIN_MS: '1200' }
  let { app, page } = await launch(slow)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const giveTask = async (prompt) => {
    await page.getByLabel('Give a task').fill(prompt)
    await button('Start task').click()
  }

  await button('New project').first().click()
  await page.getByLabel('Name').fill('Harbour')
  await chooseFolder(work)
  await button('Change…').click()
  await page.getByText(work, { exact: true }).waitFor()
  await button('Create project').click()
  const path = join(work, 'Harbour')

  // Connect. No task can be given before that.
  await button('Connect Claude Code').waitFor()
  assert.equal(await page.getByLabel('Give a task').count(), 0)
  await app.evaluate(({ shell }) => { shell.openExternal = async (url) => { globalThis.opened = url } })
  await button('Connect Claude Code').click()
  await button('Open the page again').click()
  await shot('agent-1-connecting')
  assert.match(await app.evaluate(() => globalThis.opened), /^https:\/\/claude\.ai\//)
  await page.getByText('✓ Connected').waitFor()

  // A task runs, shows its steps, and ends as a checkpoint.
  await giveTask('Make a page')
  await page.getByText('I will make the page.').waitFor()
  await page.getByText('In progress').waitFor()
  await shot('agent-2-working')
  await page.getByText('The page is ready.').waitFor()
  await page.locator('.timeline').getByText('Make a page').waitFor()
  assert.equal(readFileSync(join(path, 'index.html'), 'utf8'), '<h1>Hello</h1>')
  await shot('agent-3-done')

  // The user's own changes are saved only after asking.
  writeFileSync(join(path, 'mine.txt'), 'x')
  await giveTask('NOTHING')
  await page.getByRole('dialog').getByText('Save your own changes first?').waitFor()
  await button('Save and start').click()
  await page.getByText('Nothing to change.').waitFor()

  // Stop.
  await giveTask('SLOW work')
  await page.getByText('Writing half.txt').waitFor()
  await button('Stop').click()
  await page.getByText('Not finished').waitFor()
  assert.ok(!existsSync(join(path, 'half.txt')))

  // Quit in the middle: the app asks, "Keep working" keeps it, and the work survives.
  // The last run's steps are still on screen, so wait for the new file itself.
  await giveTask('SLOW again')
  await button('Stop').waitFor()
  for (let i = 0; i < 100 && globSync(join(dataDir, 'worktrees/*/*/half.txt')).length === 0; i++) await page.waitForTimeout(50)
  await app.evaluate(({ dialog, app }) => {
    globalThis.asked = 0
    dialog.showMessageBox = async () => ({ response: globalThis.asked++ === 0 ? 1 : 0, checkboxChecked: false })
    app.quit()
  })
  await page.waitForTimeout(400)
  assert.equal(await app.evaluate(() => globalThis.asked), 1)
  assert.ok(await button('Stop').isVisible())
  await app.close()
  ;({ app, page } = await launch(slow))
  await page.getByRole('button', { name: /Harbour/ }).click()
  await page.getByText('Ensemble was closed while this was running.').waitFor()
  await shot('agent-4-interrupted')
  await button('Continue').first().click()
  await page.locator('.timeline').getByText('SLOW again').waitFor()
  assert.equal(readFileSync(join(path, 'index.html'), 'utf8'), 'resumed after half')
})
