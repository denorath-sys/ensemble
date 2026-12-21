// Takes the README's pictures: the real app, with stand-in agents that give demo answers.
// Run on a Mac after `npm run build`: node apps/desktop/e2e/showcase/shots.mjs
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appTest } from '../harness.mjs'

const out = fileURLToPath(new URL('../../../../docs/images/', import.meta.url))
const shots = fileURLToPath(new URL('../../../../e2e-output/', import.meta.url))
const demo = fileURLToPath(new URL('./demo.json', import.meta.url))
mkdirSync(out, { recursive: true })
// English dates whatever this computer's language is.
const args = ['-AppleLanguages', '(en-GB)', '-AppleLocale', 'en_GB']

await appTest('showcase', async ({ launch, shot, chooseFolder, work, dataDir }) => {
  for (const marker of ['signed-in', 'codex-signed-in']) writeFileSync(join(dataDir, `../${marker}`), '')
  const { app, page } = await launch({ FAKE_DEMO: demo, FAKE_WORK_MS: '900', FAKE_TALK_MS: '700' }, args)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const keep = async (name, height = 820) => {
    // Twice as many pixels, for sharp pictures on any screen: a window twice the size, zoomed in twice.
    await page.setViewportSize({ width: 2360, height: height * 2 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(2))
    await page.waitForTimeout(400)
    await shot(`showcase-${name}`)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1))
    await page.setViewportSize({ width: 1180, height })
    copyFileSync(join(shots, `showcase-${name}.png`), join(out, `${name}.png`))
  }

  // A project with a team from three providers.
  await page.getByLabel('Name').fill('Tide Table')
  await page.getByLabel('What do you want to make?').fill("A one-page tide table for our harbour: today's high and low water, easy to read on a phone.")
  await chooseFolder(work)
  await button('Change…').click()
  await button('Create project').click()
  await button('Use this team').click()
  await page.getByRole('group', { name: 'Designer, Claude Code' }).waitFor()
  for (const [role, agent] of [['Coder', 'Codex'], ['Designer', 'OpenCode']]) {
    await button(`Remove the ${role}`).click()
    await button('Remove').click()
    await page.getByRole('group', { name: `${role}, Claude Code` }).waitFor({ state: 'detached' })
    const add = button('+ Add someone')
    await add.or(page.getByLabel('Agent', { exact: true })).first().waitFor()
    if (await add.isVisible()) await add.click()
    await page.getByLabel('Agent', { exact: true }).selectOption({ label: agent })
    await page.getByLabel('Role').fill(role)
    await button('Add to team').click()
    await page.getByRole('group', { name: `${role}, ${agent}` }).waitFor()
  }
  const done = button('Done')
  if (await done.isVisible()) await done.click()
  await button('Send').click()
  const tasks = page.locator('.tasks li')
  await tasks.getByText('The team is working on it').waitFor()
  await page.waitForTimeout(400)
  await shot('showcase-working')
  await tasks.filter({ hasText: 'A one-page tide table' }).getByText('Done', { exact: true }).waitFor({ timeout: 20_000 })
  await page.getByText('The tide table is ready.').waitFor()
  await keep('project')
  await page.emulateMedia({ colorScheme: 'dark' })
  await keep('project-dark')
  await page.emulateMedia({ colorScheme: 'light' })

  // Ask three models at once.
  await button('New chat').click()
  await page.getByRole('checkbox', { name: 'Claude Code' }).waitFor()
  const chip = (name) => page.locator('label.chip', { hasText: name })
  await chip('Codex').click()
  await chip('OpenCode').click()
  await page.getByLabel('Message').fill('Suggest a name for a café by the harbour, and say why.')
  await page.getByLabel('Message').press('Enter')
  await page.getByText('The Mooring.', { exact: false }).waitFor()
  await page.getByText('Slack Water', { exact: false }).waitFor()
  await page.getByText('The Bollard.', { exact: false }).waitFor()
  await page.emulateMedia({ colorScheme: 'dark' })
  await keep('compare-dark', 640)
  await page.emulateMedia({ colorScheme: 'light' })
  await keep('compare', 640)

  // The agents and what is left of each plan.
  await page.locator('.sidebar').getByRole('button', { name: 'Agents' }).click()
  await button('Connect Codex').or(page.getByText('Connected').first()).first().waitFor()
  await keep('agents', 760)
}, 120_000)
