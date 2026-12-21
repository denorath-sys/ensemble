// Just talking: several models side by side, going on with one, and asking about a project. Nothing is changed.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appTest } from './harness.mjs'

await appTest('chat', async ({ launch, shot, chooseFolder, work, dataDir }) => {
  // Claude Code and Codex stand-ins are signed in; OpenCode needs no account.
  for (const marker of ['signed-in', 'codex-signed-in']) writeFileSync(join(dataDir, `../${marker}`), '')
  const { page } = await launch({ FAKE_TALK_MS: '600' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const sidebar = page.locator('.sidebar')

  // Ask three at once and compare.
  await button('New chat').click()
  await page.getByText('Ask anything', { exact: true }).waitFor()
  await page.getByRole('checkbox', { name: 'Claude Code' }).waitFor()
  assert.ok(await page.getByRole('checkbox', { name: 'Claude Code' }).isChecked())
  const chip = (name) => page.locator('label.chip', { hasText: name })
  await chip('Codex').click()
  await chip('OpenCode').click()
  await page.getByRole('button', { name: 'Just talk · 3 models' }).or(page.getByText('Just talk · 3 models')).waitFor()
  await page.getByLabel('Message').fill('TALK three names for a sea game')
  await page.getByLabel('Message').press('Enter')
  await page.getByRole('status').first().waitFor()
  await shot('chat-1-thinking')
  const answers = page.getByRole('group', { name: 'Answers side by side' })
  await answers.getByText('First, Claude says: three names for a sea game').waitFor()
  await answers.getByText('First, Codex says: three names for a sea game').waitFor()
  await answers.getByText(/First, .* says: three names for a sea game/).nth(2).waitFor()
  await sidebar.getByRole('button', { name: 'TALK three names for a sea game' }).waitFor()
  await shot('chat-2-compare')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('chat-2-compare-dark')
  await page.emulateMedia({ colorScheme: 'light' })

  // Go on with one of them. It remembers its own answer.
  await button('Continue with Codex').click()
  await page.getByText('Just talk · Codex').waitFor()
  assert.ok(!(await page.getByRole('checkbox', { name: 'Claude Code' }).isChecked()))
  await page.getByLabel('Message').fill('TALK the second one')
  await button('Send').click()
  await page.getByRole('article', { name: 'Answer from Codex' }).or(page.getByLabel('Answer from Codex')).getByText('Again, Codex says: the second one').waitFor()
  await shot('chat-3-continued')

  // Turn it into a project: the question becomes the goal.
  await button('Chat options').click()
  await button('Make this a project').click()
  assert.equal(await page.getByLabel('What do you want to make?').inputValue(), 'TALK three names for a sea game')

  // Delete the chat. Its own folder goes too.
  await sidebar.getByRole('button', { name: 'TALK three names for a sea game' }).click()
  await button('Chat options').click()
  await button('Delete chat').click()
  await page.locator('dialog').getByRole('button', { name: 'Delete chat' }).click()
  await sidebar.getByRole('button', { name: 'TALK three names for a sea game' }).waitFor({ state: 'detached' })
  assert.deepEqual(readdirSync(join(dataDir, 'chats')), [])

  // Ask about a project: the agent reads it and changes nothing.
  await button('New project').click()
  await page.getByLabel('Name').fill('Harbour')
  await chooseFolder(work)
  await button('Change…').click()
  await button('Create project').click()
  await button('Use this team').waitFor()
  const ask = page.getByRole('textbox', { name: 'Ask something' })
  await ask.fill('TALK what is in this project?')
  await button('Send').click()
  await page.locator('.me').getByText('Just talk').waitFor()
  await page.getByText('First, Claude says: what is in this project?').waitFor()
  assert.ok(!existsSync(join(work, 'Harbour/talk.txt')))
  await shot('chat-4-project')

  // With a team, a question can still go to anyone, and the task box stays separate.
  await button('Use this team').click()
  await page.getByRole('group', { name: 'Manager, Claude Code' }).waitFor()
  await page.getByRole('radiogroup', { name: 'Kind of message' }).getByText('Just talk').click()
  await page.getByLabel('To', { exact: true }).selectOption({ label: 'Codex' })
  await page.getByRole('textbox', { name: 'Ask something' }).fill('TALK and now?')
  await button('Send').click()
  await page.getByText('First, Codex says: and now?').waitFor()
  assert.ok(!existsSync(join(work, 'Harbour/talk.txt')) && !existsSync(join(work, 'Harbour/codex.txt')))
  await shot('chat-5-project-team')
})
