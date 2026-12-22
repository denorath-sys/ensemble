// Records the real app for the demo video, with stand-in agents that give the answers in demo.json.
// Run on a Mac after `npm run build`: node apps/desktop/e2e/showcase/record.mjs <empty folder>
// It leaves numbered frames, and timeline.json with the time of each frame and of each scene.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appTest } from '../harness.mjs'

const out = resolve(process.argv[2])
mkdirSync(out, { recursive: true })
const demo = fileURLToPath(new URL('./demo.json', import.meta.url))
const WIDTH = 1416
const HEIGHT = 912
const ZOOM = 1.2

await appTest('record', async ({ launch, chooseFolder, work, dataDir }) => {
  for (const marker of ['signed-in', 'codex-signed-in']) writeFileSync(join(dataDir, `../${marker}`), '')
  const { app, page } = await launch({ FAKE_DEMO: demo, FAKE_WORK_MS: '3200', FAKE_TALK_MS: '1800' }, ['-AppleLanguages', '(en-GB)', '-AppleLocale', 'en_GB'])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const pause = (ms) => page.waitForTimeout(ms)

  // Set the stage: a project with a team from three providers. Not recorded.
  await page.getByLabel('Name').fill('Tide Table')
  await page.getByLabel('What do you want to make?').fill('A tide table')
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
  if (await button('Done').isVisible()) await button('Done').click()
  const box = page.getByRole('textbox', { name: 'What should the team do?' })
  await box.fill('')
  await page.setViewportSize({ width: WIDTH, height: HEIGHT })
  await app.evaluate(({ BrowserWindow }, zoom) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]
    webContents.session.setSpellCheckerEnabled(false) // No red lines under British spelling.
    webContents.setZoomFactor(zoom)
  }, ZOOM)
  await pause(600)

  const frames = []
  const scenes = []
  const cdp = await page.context().newCDPSession(page)
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = `${String(frames.length).padStart(5, '0')}.jpg`
    writeFileSync(join(out, file), Buffer.from(data, 'base64'))
    frames.push({ file, at: metadata.timestamp })
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  })
  const scene = (name) => scenes.push({ name, at: Date.now() / 1000 })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: WIDTH, maxHeight: HEIGHT })

  scene('ask')
  await pause(900)
  await box.click()
  await box.pressSequentially("A one-page tide table for our harbour: today's high and low water, easy to read on a phone.", { delay: 38 })
  await pause(700)
  await button('Send').click()
  const tasks = page.locator('.tasks li')
  scene('split')
  await tasks.getByText('Build the page').waitFor()
  await tasks.getByText('The team is working on it').waitFor({ timeout: 15_000 })
  scene('work')
  for (const title of ['Build the page', 'Choose the colours']) await tasks.filter({ hasText: title }).getByText('Done', { exact: true }).waitFor({ timeout: 20_000 })
  scene('check')
  await page.getByText('The tide table is ready.').waitFor({ timeout: 25_000 })
  await tasks.filter({ hasText: 'A one-page tide table' }).getByText('Done', { exact: true }).waitFor({ timeout: 20_000 })
  scene('done')
  await pause(5000)

  scene('compare')
  await button('New chat').click()
  await page.getByRole('checkbox', { name: 'Claude Code' }).waitFor()
  await pause(600)
  for (const name of ['Codex', 'OpenCode']) { await page.locator('label.chip', { hasText: name }).click(); await pause(450) }
  await page.getByLabel('Message').pressSequentially('Suggest a name for a café by the harbour, and say why.', { delay: 38 })
  await pause(400)
  await page.getByLabel('Message').press('Enter')
  for (const text of ['The Mooring.', 'Slack Water', 'The Bollard.']) await page.getByText(text, { exact: false }).waitFor()
  await pause(4500)

  scene('plans')
  await page.locator('.sidebar').getByRole('button', { name: 'Agents' }).click()
  await pause(3800)
  scene('end')
  await cdp.send('Page.stopScreencast')
  writeFileSync(join(out, 'timeline.json'), JSON.stringify({ frames, scenes }, null, 1))
  console.log(`${frames.length} frames; ${scenes.map((s) => `${s.name} ${(s.at - scenes[0].at).toFixed(1)}s`).join(', ')}`)
}, 150_000)
