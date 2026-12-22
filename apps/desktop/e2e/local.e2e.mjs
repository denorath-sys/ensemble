// A model on this computer: turn on LM Studio's server, choose a model, and let it work in a team with Claude Code.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appTest } from './harness.mjs'
import { startLmStudio } from '../../../packages/adapters/test/fake-local.mjs'

await appTest('local', async ({ launch, shot, chooseFolder, work, dataDir }) => {
  const studio = await startLmStudio({ on: false })
  try {
    writeFileSync(join(dataDir, '../signed-in'), '') // Claude Code is signed in.
    const env = { FAKE_LM_STUDIO: studio.url }
    let { app, page } = await launch(env)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const card = () => page.getByRole('article', { name: 'Local model setup' })
    const openAgents = () => page.locator('.sidebar').getByRole('button', { name: 'Agents' }).click()

    // The server is off. One button turns it on.
    await openAgents()
    await card().getByText('its server is off', { exact: false }).waitFor()
    await shot('local-1-off')
    await card().getByRole('button', { name: 'Turn on LM Studio’s server' }).click()
    await card().getByText('✓ Connected').waitFor()
    await card().getByText('your project is not sent to a model provider', { exact: false }).waitFor()
    assert.equal(await card().getByLabel('Model').inputValue(), 'lmstudio/qwen/qwen3-8b')
    await shot('local-2-connected')

    // It gets a place in the suggested team, next to Claude Code.
    await button('New project').click()
    await page.getByLabel('Name').fill('Harbour')
    await chooseFolder(work)
    await button('Change…').click()
    await button('Create project').click()
    await button('Use this team').click()
    await page.getByRole('group', { name: 'Manager, Claude Code' }).waitFor()
    await page.getByRole('group', { name: 'Writer, Local model' }).waitFor()
    await page.getByLabel('To', { exact: true }).selectOption({ label: 'Writer (Local model)' })
    await page.getByRole('textbox', { name: 'Give a task' }).fill('Write the welcome text')
    await page.getByText('What this may use').click()
    await page.locator('.estimate').getByText('runs on this computer, no plan is used.', { exact: false }).waitFor()
    await button('Send').click()
    await page.locator('.tasks li').filter({ hasText: 'Write the welcome text' }).getByText('Done', { exact: true }).waitFor({ timeout: 15_000 })
    assert.ok(existsSync(join(work, 'Harbour/local.txt')))
    await shot('local-3-team')

    // The chosen model is remembered. Quitting closes the model that Ensemble opened.
    await openAgents()
    await card().getByLabel('Model').selectOption('lmstudio/tiny/talker')
    await page.waitForFunction(() => document.querySelector('.model select')?.value === 'lmstudio/tiny/talker')
    await app.close()
    assert.deepEqual(studio.calls.findLast((c) => c.path.endsWith('unload'))?.body, { instance_id: 'qwen/qwen3-8b' })
    ;({ app, page } = await launch(env))
    await openAgents()
    await card().getByText('✓ Connected').waitFor()
    assert.equal(await card().getByLabel('Model').inputValue(), 'lmstudio/tiny/talker')
  } finally {
    studio.close()
  }
})
