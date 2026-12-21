// The catalogue, a paid tool and the estimate: add an agent, add a key, approve one sound.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appTest } from './harness.mjs'

const fakes = fileURLToPath(new URL('../../../packages/adapters/test', import.meta.url))
const { CLIENT_ID, startHosted } = await import('../../../packages/core/test/fake-hosted.mjs')

await appTest('extras', async ({ launch, shot, chooseFolder, work, dataDir }) => {
  // A registry and a release, as their makers would publish them.
  const archive = execFileSync('tar', ['-cz', '-C', fakes, 'fake-catalog.mjs', 'fake-acp.mjs', 'fake-team.mjs'])
  const server = createServer((req, res) => {
    if (req.url === '/agent.tar.gz') return res.end(archive)
    if (req.url !== '/registry.json') return res.writeHead(404).end()
    const platform = `${{ darwin: 'darwin', linux: 'linux', win32: 'windows' }[process.platform]}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`
    res.end(JSON.stringify({ version: '1.0.0', agents: [
      { id: 'fake-agent', name: 'Fake Agent', version: '2.0.0', description: 'Writes files for tests.', authors: ['Tests'], license: 'MIT',
        distribution: { binary: { [platform]: { archive: `http://127.0.0.1:${server.address().port}/agent.tar.gz`, cmd: './fake-catalog.mjs', sha256: createHash('sha256').update(archive).digest('hex') } } } },
      { id: 'amp-acp', name: 'Amp', version: '1.0.0', description: 'A wrapper by someone else.', distribution: { npx: { package: 'amp-acp' } } },
      { id: 'codex-acp', name: 'Codex', version: '1.0.0', description: 'A wrapper.', distribution: { npx: { package: 'codex-acp' } } }
    ] }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const hosted = await startHosted()
  try {
    const { app, page } = await launch({
      ENSEMBLE_REGISTRY_URL: `http://127.0.0.1:${server.address().port}/registry.json`, ENSEMBLE_FAKE_HOSTED: hosted.url, ENSEMBLE_TEST_CLIENT_ID: CLIENT_ID
    })
    // The browser: the stand-in service approves at once and sends it back to Ensemble.
    await app.evaluate(({ shell }) => { shell.openExternal = async (url) => { await fetch(url) } })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.setViewportSize({ width: 1180, height: 1100 })

    // The catalogue: one agent can be added, the others say why not.
    await page.locator('.sidebar').getByRole('button', { name: 'Agents' }).click()
    await page.getByRole('tab', { name: 'Catalogue' }).click()
    const fake = page.getByRole('listitem', { name: 'Fake Agent' })
    await fake.waitFor()
    await page.getByRole('listitem', { name: 'Amp' }).getByText(/maker’s own program/).waitFor()
    await page.getByRole('listitem', { name: 'Codex' }).getByText('Already in Ensemble as Codex.').waitFor()
    await shot('extras-1-catalogue')
    await fake.getByRole('button', { name: 'Add' }).click()
    await page.getByRole('dialog').getByText(/checks that it arrived unchanged/).waitFor()
    await shot('extras-2-add')
    await page.getByRole('dialog').getByRole('button', { name: 'Add' }).click()
    await page.getByText('Fake Agent is added.', { exact: false }).waitFor()
    await fake.getByText('✓ Added').waitFor()

    // A paid tool: the cost is said first. Signing in goes through the service's own page.
    await page.getByRole('tab', { name: 'Paid tools' }).click()
    const card = page.getByRole('article', { name: 'ElevenLabs connection' })
    await card.getByText(/bills per use/).first().waitFor()
    await card.getByText('Use an API key instead').waitFor()
    await shot('extras-3-sign-in')
    // Without a safe store for sign-ins (a Linux test machine has no unlocked keyring), none is offered.
    if (!(await card.getByRole('button', { name: 'Sign in with ElevenLabs' }).isVisible())) {
      assert.equal(process.platform, 'linux', 'only Linux may lack a safe store')
      console.log('extras: no safe store here, so signing in and paid use were not tried')
      return
    }
    await card.getByRole('button', { name: 'Sign in with ElevenLabs' }).click()
    await card.getByText('✓ Signed in with your ElevenLabs account').waitFor({ timeout: 15_000 })
    await card.getByText('Agents can use 2 of its tools; 1 of them cost credits.').waitFor()
    await shot('extras-4-signed-in')
    const keys = readFileSync(join(dataDir, 'keys.json'), 'utf8')
    assert.ok(keys.includes('connector:elevenlabs:account') && !keys.includes('at_'), 'the sign-in is stored encrypted')

    // The new agent signs in through its own flow, then joins a team.
    await page.getByRole('tab', { name: 'Your agents' }).click()
    await button('Connect Fake Agent').click()
    await page.getByRole('article', { name: 'Fake Agent setup' }).getByText('✓ Connected').waitFor({ timeout: 15_000 })
    await shot('extras-4b-agents')
    await button('New project').click()
    await page.getByLabel('Name').fill('Harbour')
    await page.getByLabel('What do you want to make?').fill('A game with sounds')
    await chooseFolder(work)
    await button('Change…').click()
    await button('Create project').click()
    await button('+ Add someone').click()
    await page.getByLabel('Agent', { exact: true }).selectOption({ label: 'Fake Agent' })
    await page.getByLabel('Role').fill('Sound designer')
    await button('Add to team').click()

    // The estimate names the paid tool. The paid use waits for the user.
    await page.getByRole('group', { name: 'Sound designer, Fake Agent' }).waitFor()
    const box = page.getByRole('textbox', { name: 'Give a task' })
    await box.fill(`Add a door sound\nTEAM elevenlabs_creative_generate_in_flow {"prompt":"Door creak","node_type":"sfx","model_id":"eleven_text_to_sound_v3"}`)
    await page.getByText('What this may use').click()
    await page.locator('.estimate').getByText('bills per use. Each use waits for your OK.', { exact: false }).waitFor()
    await page.locator('.estimate').getByText('no estimate yet', { exact: false }).waitFor()
    await button('Send').click()
    const paid = page.getByRole('article', { name: 'Paid use for the Sound designer' })
    await paid.getByText('ElevenLabs: Make the sound “Door creak”').waitFor({ timeout: 15_000 })
    await paid.getByText('This one costs about 41 credits.', { exact: false }).waitFor()
    await shot('extras-5-approve')
    assert.ok(!existsSync(join(work, 'Harbour/media')))
    await paid.getByRole('button', { name: 'Approve' }).click()
    await paid.waitFor({ state: 'detached', timeout: 15_000 })
    await page.locator('.tasks li').filter({ hasText: 'Add a door sound' }).getByText('Done', { exact: true }).waitFor({ timeout: 15_000 })
    assert.equal(readFileSync(join(work, 'Harbour/media/door-creak.mp3'), 'utf8'), 'sound content.mp3')
    await shot('extras-6-done')
  } finally {
    server.close()
    hosted.close()
  }
}, process.env.CI ? 150_000 : 80_000)
