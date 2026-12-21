// Two agents that talk and hand work on, with stand-in CLIs and the real team server.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appTest } from './harness.mjs'

await appTest('team', async ({ launch, shot, chooseFolder, work, dataDir }) => {
  writeFileSync(join(dataDir, '../signed-in'), '') // The Claude Code stand-in is already connected.
  const { page } = await launch({ FAKE_TEAM_MS: '1500', FAKE_WORK_MS: '300' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const tasks = page.locator('.tasks')
  const tool = (name, input) => `TEAM ${name} ${JSON.stringify(input)}`

  await page.getByLabel('Name').fill('Harbour')
  await page.getByLabel('Every step').check()
  await chooseFolder(work)
  await button('Change…').click()
  await button('Create project').click()
  await button('+ Add someone').click()
  for (const [name, role] of [['Claude Code', 'Coder'], ['OpenCode', 'Writer']]) {
    await page.getByLabel('Agent', { exact: true }).selectOption({ label: name })
    await page.getByLabel('Role').fill(role)
    await button('Add to team').click()
    await page.getByRole('group', { name: `${role}, ${name}` }).waitFor()
  }

  // The Coder tells the Writer something and hands two tasks on. They wait for it, then for the user.
  const hand = (title) => tool('hand_off_task', { to: 'Writer', title, instructions: title })
  await page.getByRole('textbox', { name: 'Give a task' }).fill(
    ['Make the page', tool('post_message', { to: 'Writer', text: 'The page has room for two sentences.' }), hand('Write the two sentences'), hand('Translate them')].join('\n'))
  await page.getByLabel('To', { exact: true }).selectOption({ label: 'Coder (Claude Code)' })
  await button('Send').click()
  await tasks.getByText('Starts after the Coder’s task is done').first().waitFor()
  await page.locator('.note-line').getByText('The page has room for two sentences.').waitFor()
  await page.setViewportSize({ width: 1180, height: 1500 })
  await shot('team-1-handed')
  await tasks.getByText('Waiting for your OK').first().waitFor()
  assert.ok(!existsSync(join(work, 'Harbour/opencode.txt')))
  await shot('team-2-your-ok')

  await tasks.locator('li', { hasText: 'Translate them' }).getByRole('button', { name: 'Cancel task' }).click()
  await tasks.getByText('Cancelled').waitFor()
  await tasks.locator('li', { hasText: 'Write the two sentences' }).getByRole('button', { name: 'Start now' }).click()
  await page.locator('.timeline').getByText('Write the two sentences').waitFor()
  assert.ok(existsSync(join(work, 'Harbour/opencode.txt')))
  assert.match(readFileSync(join(work, 'Harbour/AGENTS.md'), 'utf8'), /- Coder \(Claude Code\)\n- Writer \(OpenCode\)/)

  // Fully automatic: the next one starts without asking.
  await button('Project settings').click()
  await page.getByLabel('Fully automatic').click() // Shown as chosen once it is saved.
  await button('Works on its own').waitFor()
  await page.keyboard.press('Escape')
  await page.getByLabel('To', { exact: true }).selectOption({ label: 'Coder (Claude Code)' })
  await page.getByRole('textbox', { name: 'Give a task' }).fill(`Make it blue\n${hand('Describe the colour')}`)
  await button('Send').click()
  await tasks.locator('li', { hasText: 'Describe the colour' }).getByText('Done').waitFor()
  await shot('team-3-done')
})
