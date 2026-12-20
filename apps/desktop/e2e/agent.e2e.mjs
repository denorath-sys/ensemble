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
  const addAgent = async (name, role) => {
    await page.getByLabel('Agent', { exact: true }).selectOption({ label: name })
    await page.getByLabel('Role').fill(role)
    await button('Add to team').click()
    await page.getByRole('article', { name: `${role}, ${name}` }).waitFor()
  }
  await button('Connect Claude Code').waitFor()
  assert.equal(await page.getByLabel('Give a task').count(), 0)
  await app.evaluate(({ shell }) => { shell.openExternal = async (url) => { globalThis.opened = url } })
  await button('Connect Claude Code').click()
  await button('Open the page again').click()
  await shot('agent-1-connecting')
  for (let i = 0; i < 40 && !(await app.evaluate(() => globalThis.opened)); i++) await page.waitForTimeout(50)
  assert.match(await app.evaluate(() => globalThis.opened), /^https:\/\/claude\.ai\//)
  await page.getByRole('article', { name: 'Claude Code setup' }).getByText('✓ Connected').waitFor()
  await addAgent('Claude Code', 'Coder')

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

  // Three agents from three providers at once.
  await button('Connect Codex').click()
  await page.getByText('40% used').waitFor()
  await addAgent('Codex', 'Tester')
  await addAgent('OpenCode', 'Writer')
  for (const [who, what] of [['Coder', 'Page again'], ['Tester', 'Check it'], ['Writer', 'Write about it']]) {
    await page.getByLabel('To', { exact: true }).selectOption({ label: `${who} (${{ Coder: 'Claude Code', Tester: 'Codex', Writer: 'OpenCode' }[who]})` })
    await giveTask(what)
    await page.locator('.tasks').getByText(what).waitFor()
  }
  await shot('agent-5-three')
  for (const what of ['Check it', 'Write about it']) await page.locator('.timeline').getByText(what).waitFor()
  assert.ok(existsSync(join(path, 'codex.txt')) && existsSync(join(path, 'opencode.txt')))
  await page.setViewportSize({ width: 1180, height: 1500 })
  await shot('agent-6-team')

  await page.getByRole('article', { name: 'Writer, OpenCode' }).getByRole('button', { name: 'Remove from team' }).click()
  await button('Remove').click()
  await page.getByRole('article', { name: 'Writer, OpenCode' }).waitFor({ state: 'detached' })
})
