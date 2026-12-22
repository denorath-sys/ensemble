// Giving pictures and files along, watching an answer being written, looking at the result in the app, and notifications.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'
import { appTest } from './harness.mjs'

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data])
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
  size.writeUInt32BE(data.length)
  sum.writeUInt32BE(crc32(body))
  return Buffer.concat([size, body, sum])
}
const header = Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0])
const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(8).fill([230, 140, 40]).flat())])
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array(8).fill(row)))), chunk('IEND', Buffer.alloc(0))])

/** Tries to get out of the preview, and writes down how that went. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Cafe</title><link rel="stylesheet" href="style.css">
<h1>Harbour Cafe</h1><button onclick="this.textContent='Ordered'">Order</button><p id="out"></p>
<script>
const out = { bridge: typeof window.ensembleBridge, node: typeof require, storage: '' }
try { parent.document.title; out.parent = 'reached' } catch { out.parent = 'blocked' }
localStorage.setItem('cups', '3'); out.storage = localStorage.getItem('cups')
document.getElementById('out').textContent = JSON.stringify(out)
</script>`

await appTest('result', async ({ launch, shot, chooseFolder, work, dataDir }) => {
  writeFileSync(join(dataDir, '../signed-in'), '')
  const demo = join(dataDir, '../demo.json')
  const log = join(dataDir, '../notices.txt')
  const notices = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
  writeFileSync(demo, JSON.stringify([
    { when: 'Make a cafe page', files: { 'index.html': PAGE, 'style.css': 'h1 { color: rgb(1, 2, 3); }\n' }, say: 'The page for the cafe is ready and it has a button to order one coffee.' },
    { when: 'Make it red', files: { 'style.css': 'h1 { color: rgb(200, 0, 0); }\n' }, say: 'Now it is red.' }
  ]))
  const { app, page } = await launch({ FAKE_DEMO: demo, FAKE_TYPE_MS: '90', ENSEMBLE_NOTICES: log })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const sidebar = page.locator('.sidebar')

  await page.getByLabel('Name').fill('Cafe')
  await chooseFolder(work)
  await button('Change…').click()
  await button('Create project').click()
  await button('+ Add someone').click()
  await page.getByLabel('Agent', { exact: true }).selectOption({ label: 'Claude Code' })
  await page.getByLabel('Role').fill('Coder')
  await button('Add to team').click()
  await page.getByRole('group', { name: 'Coder, Claude Code' }).waitFor()
  const path = join(work, 'Cafe')

  // Three ways to give something along; one is taken back.
  const task = page.getByRole('textbox', { name: 'Give a task' })
  await page.getByLabel('Attach files').setInputFiles([
    { name: 'Like this.png', mimeType: 'image/png', buffer: png }, { name: 'menu.txt', mimeType: 'text/plain', buffer: Buffer.from('Coffee 3') }
  ])
  const attached = page.locator('.composer .attached li')
  await attached.getByText('menu.txt').waitFor()
  const drop = (kind) => task.evaluate((el, [how, data]) => {
    const files = new DataTransfer()
    files.items.add(new File([Uint8Array.from(data)], `${how}.png`, { type: 'image/png' }))
    el.dispatchEvent(how === 'paste'
      ? new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true })
      : new DragEvent('drop', { dataTransfer: files, bubbles: true, cancelable: true }))
  }, [kind, [...png]])
  await drop('paste')
  await attached.getByText('paste.png').waitFor()
  await drop('drop')
  await attached.getByText('drop.png').waitFor()
  await button('Remove drop.png').click()
  await attached.getByText('drop.png').waitFor({ state: 'detached' })
  assert.equal(await attached.count(), 3)
  await page.waitForFunction(() => [...document.querySelectorAll('.composer .attached img')].every((i) => i.naturalWidth === 8))
  await task.fill('Make a cafe page like in the picture')
  await shot('result-1-attached')
  await button('Send').click()

  // The answer can be read while it is being written.
  const text = page.locator('.msg .text')
  await text.getByText(/^The page for/).waitFor()
  assert.ok(!(await text.innerText()).includes('coffee'))
  await shot('result-2-writing')
  await button('See the result').waitFor()
  assert.equal(await page.locator('.me .attached li').count(), 3)
  assert.equal(await attached.count(), 0)
  assert.deepEqual(readdirSync(path).filter((f) => !f.startsWith('.')).sort(), ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'README.md', 'index.html', 'style.css'])
  assert.ok(!existsSync(join(path, '.ensemble')))

  // The page runs next to the conversation, and is a stranger to the app.
  await button('See the result').click()
  const preview = page.frameLocator('iframe[title="Preview of index.html"]')
  await preview.getByRole('button', { name: 'Order' }).click()
  await preview.getByRole('button', { name: 'Ordered' }).waitFor()
  assert.deepEqual(JSON.parse(await preview.locator('#out').innerText()), { bridge: 'undefined', node: 'undefined', storage: '3', parent: 'blocked' })
  const colour = () => preview.locator('h1').evaluate((el) => getComputedStyle(el).color)
  assert.equal(await colour(), 'rgb(1, 2, 3)')
  await shot('result-3-page')
  const frame = () => page.frames().find((f) => f.url().startsWith('preview://'))
  const projectId = new URL(frame().url()).host
  await frame().evaluate(() => { location.href = 'https://example.com/' })
  await page.waitForTimeout(300)
  assert.match(frame().url(), /^preview:/)
  await preview.getByRole('heading', { name: 'Harbour Cafe' }).waitFor()
  writeFileSync(join(path, '.env'), 'KEY=1')
  const status = (url) => app.evaluate(({ net }, u) => net.fetch(u).then((r) => r.status), url)
  assert.equal(await status(`preview://${projectId}/index.html`), 200)
  assert.equal(await status(`preview://${projectId}/`), 200)
  for (const hidden of ['.env', '.git/config', '%2e%2e/notices.txt', '..%2f..%2fnotices.txt']) assert.equal(await status(`preview://${projectId}/${hidden}`), 404)
  assert.equal(await status('preview://someone-else/index.html'), 404)

  // The next task changes it, and the open result follows by itself.
  await task.fill('Make it red')
  await button('Send').click()
  await text.getByText('Now it is red.').waitFor() // Not the same words in the list of steps.
  await button('See the result').nth(1).waitFor()
  await page.waitForFunction(() => document.querySelector('iframe'))
  for (let i = 0; i < 40 && (await colour().catch(() => '')) !== 'rgb(200, 0, 0)'; i++) await page.waitForTimeout(50)
  assert.equal(await colour(), 'rgb(200, 0, 0)')
  await button('See the result').nth(1).click()
  await preview.getByRole('heading', { name: 'Harbour Cafe' }).waitFor()
  await page.getByLabel('File', { exact: true }).selectOption('style.css')
  await page.getByText('What changed', { exact: true }).click()
  await page.locator('.diff .gone').getByText('h1 { color: rgb(1, 2, 3); }').waitFor()
  await page.locator('.diff .added').getByText('h1 { color: rgb(200, 0, 0); }').waitFor()
  await shot('result-4-changes')

  // A page that never stops working must not take the app with it.
  await page.getByLabel('File', { exact: true }).selectOption('index.html')
  await page.getByRole('radiogroup', { name: 'What to show' }).waitFor({ state: 'detached' })
  await preview.getByRole('heading', { name: 'Harbour Cafe' }).waitFor()
  await frame().evaluate(() => { setTimeout(() => { for (;;); }, 0) })
  await page.waitForTimeout(200)
  await button('Close the result').click()
  await page.getByRole('group', { name: 'Coder, Claude Code' }).waitFor()
  await button('Look at the files here').click()
  await page.getByLabel('File', { exact: true }).selectOption('README.md')
  await page.locator('.result').getByRole('heading', { name: 'Cafe' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('group', { name: 'Coder, Claude Code' }).waitFor()

  // Each finished request was told once. A click on it leads back here. The user can turn it off.
  assert.deepEqual(notices().map((n) => [n.title, n.body]), [['Cafe', 'Done: Make a cafe page like in the picture'], ['Cafe', 'Done: Make it red']])
  await sidebar.getByRole('button', { name: 'Settings' }).click()
  const tell = page.getByRole('checkbox', { name: 'Tell me when work is done or an agent has a question' })
  assert.ok(await tell.isChecked())
  await shot('result-5-settings')
  await app.evaluate(({ BrowserWindow }, place) => BrowserWindow.getAllWindows()[0].webContents.send('go', place), notices()[0].place)
  await page.getByRole('group', { name: 'Coder, Claude Code' }).waitFor()
  await sidebar.getByRole('button', { name: 'Settings' }).click()
  await tell.click()

  // A picture in a chat.
  await button('New chat').click()
  await page.getByLabel('Attach files').setInputFiles({ name: 'cat.png', mimeType: 'image/png', buffer: png })
  await attached.getByText('cat.png').waitFor()
  await page.getByLabel('Message').fill('TALK what is this?')
  await page.getByLabel('Message').press('Enter')
  await page.getByText(/^First, Claude says: what is this\?/).waitFor()
  await page.locator('.working-text').waitFor({ state: 'detached' })
  await page.locator('.me .attached').getByText('cat.png').waitFor()
  await shot('result-6-chat')
  assert.equal(notices().length, 2)
})
