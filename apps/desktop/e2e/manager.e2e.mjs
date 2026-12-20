// One request to a manager: it asks, hands the parts out and checks them. Then one step back.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appTest } from './harness.mjs'

await appTest('manager', async ({ launch, shot, chooseFolder, work, dataDir }) => {
  writeFileSync(join(dataDir, '../signed-in'), '') // The Claude Code stand-in is already connected.
  const { page } = await launch({ FAKE_WORK_MS: '700' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const tool = (name, input) => `TEAM ${name} ${JSON.stringify(input)}`
  const hand = (to, title, after = []) => tool('hand_off_task', { to, title, instructions: `NOTHING ${title}`, after })
  const tasks = page.locator('.tasks li')

  await button('New project').first().click()
  await page.getByLabel('Name').fill('Harbour')
  await page.getByLabel(/What|Goal/).first().fill('A dice game')
  await chooseFolder(work)
  await button('Change…').click()
  await button('Create project').click()

  // One click makes the team, and the goal is the first request.
  await button('Use this team').click()
  await page.getByRole('article', { name: 'Designer, Claude Code' }).waitFor()
  const box = page.getByLabel('What should the team do?')
  assert.equal(await box.inputValue(), 'A dice game')
  await page.setViewportSize({ width: 1180, height: 1500 })
  await shot('manager-1-team')

  await box.fill(['A dice game', tool('ask_user', { question: 'Should two people play against each other, or one alone?', options: ['Two people', 'One alone'] }),
    hand('Coder', 'Build the game'), hand('Designer', 'Choose the colours'), hand('Designer', 'Check the look', ['Build the game'])].join('\n'))
  await button('Start').click()
  const question = page.getByRole('article', { name: 'Question from the Manager' })
  await question.waitFor()
  await tasks.getByText('Waiting for your answer').waitFor()
  await shot('manager-2-question')
  assert.ok(!existsSync(join(work, 'Harbour/index.html')))
  await question.getByRole('button', { name: 'Two people' }).click()
  await question.waitFor({ state: 'detached' })

  await tasks.getByText('The team is working on it').waitFor()
  await shot('manager-3-working')
  await tasks.filter({ hasText: 'A dice game' }).getByText('Done', { exact: true }).waitFor({ timeout: 15_000 })
  assert.equal(await tasks.getByText('Done', { exact: true }).count(), 4)
  await page.locator('.timeline').getByText('A dice game').first().waitFor()
  assert.ok(existsSync(join(work, 'Harbour/index.html')))

  // One step back, and forward again.
  await button('Go back to “Project created”').click()
  await page.getByRole('dialog').getByText('Nothing is lost').waitFor()
  await shot('manager-4-back')
  await button('Go back').click()
  await page.locator('.timeline').getByText('Back to “Project created”', { exact: true }).waitFor()
  assert.ok(!existsSync(join(work, 'Harbour/index.html')))
  await button('Go back to “A dice game”').click()
  await button('Go back').click()
  await page.locator('.timeline').getByText('Back to “A dice game”', { exact: true }).waitFor()
  assert.ok(existsSync(join(work, 'Harbour/index.html')))
  await shot('manager-5-done')
})
