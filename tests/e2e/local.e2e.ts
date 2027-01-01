import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { CARD, strataKit } from '../strata-kit'
import { actions, launch, type Running } from './launch'

// Settings, Models: with a stand-in for the engine, which behaves as mode.json says.
test.describe.configure({ mode: 'serial' })
// A short name, because the engine's paths are long.
const dir = mkdtempSync(path.join(tmpdir(), 'zl-')), file = path.join(dir, 'model.gguf')
let kit: Awaited<ReturnType<typeof strataKit>>, app: Running
const { say, shot, finished, replies } = actions(() => app, () => '')
/** The card of the model. The one for sharing comes after it. */
const card = () => app.page.getByRole('tabpanel').getByRole('region').first()
const button = (name: string) => card().getByRole('button', { name, exact: true })
const state = () => app.page.evaluate(async () => (await (window as any).zorqel.invoke('strata.get')).value)
const openPage = async () => { await app.page.getByRole('button', { name: 'Settings', exact: true }).click(); await app.page.getByRole('tab', { name: 'Models' }).click() }

test.beforeAll(async () => {
  kit = await strataKit(['1.0.0'])
  const standIn = path.join(kit.dir, 'stand-in.json')
  writeFileSync(standIn, JSON.stringify({ releases: kit.releases, models: [kit.rich], folder: kit.options.folder, hardware: CARD, python: process.execPath, pause: 10, startMs: 20_000, minuteMs: 100, pick: kit.files }))
  process.env.ZORQEL_TEST_STRATA = standIn
  app = await launch(dir)
})
test.afterAll(async () => { await app?.close(); delete process.env.ZORQEL_TEST_STRATA; await kit?.close(); rmSync(kit.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })

test('shows before the installation whether the model runs, what is downloaded and where it goes', async () => {
  await openPage()
  await expect(card().getByRole('img', { name: 'Fits on the graphics card' })).toBeVisible()
  await expect(card()).toContainText('195 KB')
  await expect(card()).toContainText('The part for pictures49 KB')
  await expect(card()).toContainText('Licence: none')
  await expect(card()).toContainText(kit.get.folder)
  await expect(card()).toContainText('GitHub')
  await expect(card()).toContainText('Strata engine 1.0.0')
  await shot('local-offer')
  // The user's own files: nothing can start before a folder was chosen.
  await card().getByLabel('Use files that I already have').click()
  await expect(card()).toContainText('No folder chosen yet')
  await expect(card()).toContainText('Nothing to download')
  await expect(button('Download and load')).toBeDisabled()
  await card().getByLabel('Download them').click()
  await expect(button('Download and load')).toBeEnabled()
  // Choosing a place that already has the model: it is used, and not downloaded again.
  await button('Choose another place').click()
  await expect(card()).toContainText('The model is already here')
  await expect(card()).toContainText('Zorqel only reads these files')
  await expect(card()).toContainText(kit.files)
  await expect(button('Load model')).toBeEnabled()
  await expect(button('Delete the files'), 'they belong to the user').toHaveCount(0)
  await shot('local-found')
  // The folder is known from now on, also when the page is opened again.
  await app.page.getByRole('tab', { name: 'General' }).click()
  await app.page.getByRole('tab', { name: 'Models' }).click()
  await expect(button('Load model')).toBeEnabled()
  await button('Use other files').click()
  await expect(card().getByLabel('Download them')).toBeChecked()
  await expect(card()).toContainText(kit.get.folder)
})

test('pauses the download, and goes on after a restart', async () => {
  // The engine comes first, and then the model, which is the large part.
  kit.net.slow = '/model/'
  await button('Download and load').click()
  await expect(card().getByRole('status')).toContainText('Downloading the model')
  await button('Pause').click()
  await expect(card()).toContainText('The installation is paused')
  await shot('local-paused')
  await app.close()
  app = await launch(dir)
  await openPage()
  await expect(card()).toContainText('The installation is paused')
  kit.net.slow = false
  await button('Continue').click()
  await expect(card()).toContainText('Ready', { timeout: 30_000 })
  await expect(card()).toContainText('Zorqel')
})

test('unloads by itself, and loads again with a message', async () => {
  const { page } = app
  await card().getByLabel(/Take it out of memory after/).selectOption('5')
  await expect(card()).toContainText('Not loaded', { timeout: 15_000 })
  await shot('local-installed')
  await page.getByRole('button', { name: 'Back to chat' }).click()
  kit.mode({ loads: 5000 })
  await say('Hello')
  await expect(page.locator('.live')).toContainText('The model is loading')
  await shot('chat-loading')
  kit.mode()
  await expect(replies().last()).toContainText('Hello from 1.0.0', { timeout: 20_000 })
  await finished()
})

test('Connections says where the built-in model is set up, and offers nothing that does not fit', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const built = page.getByRole('region', { name: 'Built-in model' })
  await expect(built).toContainText('Models')
  await expect(built.getByRole('button', { name: 'Remove' })).toHaveCount(0)
  await expect(built.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
  await expect(built).not.toContainText('127.0.0.1')
})

test('stops, starts, restarts, and says why it does not start', async () => {
  await app.page.getByRole('tab', { name: 'Models' }).click()
  await card().getByLabel(/Take it out of memory after/).selectOption('0')
  if ((await state()).phase === 'asleep') await button('Load now').click()
  await expect(button('Restart')).toBeVisible({ timeout: 15_000 })
  await button('Restart').click()
  await expect(button('Restart')).toBeEnabled({ timeout: 15_000 })
  await button('Stop').click()
  await expect(card()).toContainText('does not load until you start it')
  kit.mode({ broken: '1.0.0' })
  await button('Start').click()
  await expect(card().getByRole('alert')).toContainText('cannot load', { timeout: 15_000 })
  await shot('local-failed')
  kit.mode()
  await button('Start').click()
  await expect(button('Restart')).toBeVisible({ timeout: 15_000 })
})

test('shows how the model is doing, and what it does not know', async () => {
  const monitor = app.page.getByRole('region', { name: 'Monitor' }), row = (name: string) => monitor.locator('dl > div').filter({ has: app.page.locator('dt', { hasText: new RegExp(`^${name}$`) }) }).locator('dd')
  await expect(row('State')).toHaveText('Loaded')
  await expect(row('Requests')).toHaveText('None')
  await expect(row('Graphics memory')).toHaveText('14.3 GB of 16.0 GB (90%)')
  await expect(row('Temperature')).toHaveText('50 °C')
  await expect(row('Use of the graphics card')).toHaveText('1%')
  await expect(row('Writing')).toHaveText('No answer yet')
  await shot('monitor')
  await button('Stop').click()
  await expect(monitor).toContainText('Stopped')
  await expect(monitor.locator('dl')).toHaveCount(0)
  kit.mode({ noCard: true, slow: 5000 })
  await button('Start').click()
  await expect(row('Temperature')).toHaveText('Not available', { timeout: 15_000 })
  await expect(row('Graphics memory')).toHaveText('Not available')
  // While it writes, and after that.
  await app.page.getByRole('button', { name: 'Back to chat' }).click()
  await say('Hello')
  await openPage()
  await expect(row('Requests')).toHaveText('1 running')
  await expect(row('Writing')).toHaveText('86 tokens/s')
  await expect(row('Context')).toContainText('83,369 of 131,072 (64%) tokens')
  await shot('monitor-busy')
  await expect(row('Writing')).toHaveText('100 tokens/s in the last answer', { timeout: 10_000 })
  await button('Stop').click()
  await expect(monitor).toContainText('Stopped')
  kit.mode()
  await button('Start').click()
  await expect(button('Restart')).toBeVisible({ timeout: 15_000 })
})

test('changes how the model is loaded, with pictures, and says what the engine got', async () => {
  const { page } = app, load = page.getByRole('region', { name: 'Load settings' }), save = load.getByRole('button', { name: 'Save and reload' }), got = () => kit.starts().at(-1).profile
  await expect(load.getByLabel('Drafting')).toHaveValue('')
  await expect(load).toContainText('Recommended (131,072)')
  await expect(load).toContainText('takes about 1.3 GB of memory')
  await expect(save).toBeDisabled()
  await shot('load-settings')
  await load.getByLabel('Context', { exact: true }).selectOption({ label: '65,536 tokens' })
  await expect(load).toContainText('takes about 0.6 GB of memory')
  // On from the start, so their part came with the installation.
  await expect(load).toContainText('Recommended (the graphics card)')
  expect(got()).toMatchObject({ vision: { gpu: true } })
  await load.getByLabel('Pictures').selectOption({ label: 'Read by the processor, slower' })
  await expect(load).not.toContainText('downloaded first')
  await save.click()
  await expect(save).toBeDisabled()
  await expect.poll(async () => (await state()).phase, { timeout: 20_000 }).toBe('ready')
  expect(got()).toMatchObject({ vision: { gpu: false }, qwen4_mtp_spec: 3 })
  expect(got().args.join(' ')).toContain('--max-context 65536')
  // Chat takes pictures now.
  expect(await page.evaluate(async () => (await (window as any).zorqel.invoke('models.list')).value.find((m: any) => m.connectionId === 'built-in').images)).toBe('yes')
})

test('finds expert settings, takes them as text, and refuses what is not allowed', async () => {
  const load = app.page.getByRole('region', { name: 'Load settings' }), text = load.getByRole('textbox', { name: /Settings that differ/ })
  await load.getByText('Expert settings', { exact: true }).click()
  await expect(load.getByLabel('Effort by default')).toBeVisible()
  await shot('load-expert')
  await load.getByRole('searchbox').fill('thinking')
  await expect(load.getByLabel('Thinking limit')).toBeVisible()
  await expect(load.getByLabel('Min P')).toHaveCount(0)
  await load.getByLabel('Thinking limit').fill('500')
  await load.getByRole('button', { name: 'JSON' }).click()
  await expect(text).toHaveValue(/"thinkingLimit": 500/)
  await text.fill('{ "host": "0.0.0.0" }')
  await load.getByRole('button', { name: 'Use this text' }).click()
  await expect(load.getByRole('alert')).toContainText('"host" is not a setting')
  await text.fill('{ "effort": "low", "drafting": 0, "pictures": "off" }')
  await load.getByRole('button', { name: 'Use this text' }).click()
  await shot('load-json')
  await load.getByRole('button', { name: 'Save and reload' }).click()
  await expect.poll(() => kit.starts().at(-1).profile.effort, { timeout: 20_000 }).toBe('low')
  expect(kit.starts().at(-1).profile).not.toHaveProperty('vision')
  await expect(button('Restart')).toBeVisible({ timeout: 15_000 })
})

test('measures the speed, says when settings do not fit, and goes back to the last that worked', async () => {
  const load = app.page.getByRole('region', { name: 'Load settings' })
  await load.getByRole('button', { name: 'Test speed' }).click()
  const row = load.locator('tbody tr').first()
  await expect(row).toContainText('Drafting: Off, Pictures: Off, Effort by default: Low', { timeout: 20_000 })
  await expect(row).toContainText('2,000')
  await shot('load-speed')
  kit.mode({ maxContext: 131_072 })
  await load.getByLabel('Context', { exact: true }).selectOption({ label: '262,144 tokens' })
  await expect(load.getByRole('button', { name: 'Test speed' })).toBeDisabled()
  await load.getByRole('button', { name: 'Save and reload' }).click()
  await expect(card().getByRole('alert')).toContainText('These settings need more memory', { timeout: 20_000 })
  await shot('load-too-much')
  await load.getByRole('button', { name: 'Use the last settings that worked' }).click()
  await expect(button('Restart')).toBeVisible({ timeout: 20_000 })
  kit.mode()
  await load.getByRole('button', { name: 'Reset settings' }).click()
  await load.getByRole('button', { name: 'Save and reload' }).click()
  await expect.poll(async () => { const s = await state(); return [s.phase, s.settings.effort, s.settings.drafting] }, { timeout: 20_000 }).toEqual(['ready', null, null])
})

test('deletes the engine and the files it downloaded, after asking', async () => {
  const model = path.join(kit.get.folder, path.basename(file)), dialog = app.page.getByRole('dialog')
  expect(existsSync(model)).toBe(true)
  await button('Delete').click()
  await expect(dialog.getByLabel(/Also delete the model files/)).toBeChecked()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(existsSync(model)).toBe(true)
  await button('Delete').click()
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(button('Download and load')).toBeVisible({ timeout: 15_000 })
  expect([existsSync(model), existsSync(path.join(dir, 's', '1.0.0'))]).toEqual([false, false])
  expect(app.errors).toEqual([])
})

test('uses files that are already there, and never deletes them', async () => {
  // The folder dialog belongs to Windows, so the stand-in answers for it.
  await button('Choose another place').click()
  await expect(card()).toContainText('The model is already here')
  await button('Load model').click()
  await expect(card()).toContainText('You. Zorqel only reads them.', { timeout: 30_000 })
  await expect(button('Restart')).toBeVisible({ timeout: 15_000 })
  await button('Delete').click()
  await expect(app.page.getByRole('dialog')).toContainText('Your own model files stay')
  await app.page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  // The files stay, so one click loads them again, also after a restart and without the engine's folder.
  await expect(button('Load model')).toBeVisible({ timeout: 15_000 })
  expect(existsSync(path.join(kit.files, 'model.gguf'))).toBe(true)
  await app.close()
  rmSync(path.join(dir, 's'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  app = await launch(dir)
  await openPage()
  await expect(card()).toContainText(kit.files)
  await expect(card()).toContainText('The first time, this also gets the engine and the missing parts')
  await shot('local-remembered')
  await button('Load model').click()
  await expect(button('Restart')).toBeVisible({ timeout: 30_000 })
})

test('warns about an older AMD driver, and does not offer an installation for a processor that is too old', async () => {
  await app.close()
  const pcs = [{ ...CARD, cards: [{ ...CARD.cards[0]!, driver: '31.0.21013.1000' }] }, { ...CARD, processor: { name: 'Xeon E5-2670 v2', avx2: false } }]
  for (const [i, hardware] of pcs.entries()) {
    const at = path.join(kit.dir, `pc${i}.json`), fresh = mkdtempSync(path.join(tmpdir(), 'zl-'))
    writeFileSync(at, JSON.stringify({ releases: kit.releases, models: [kit.rich], folder: kit.options.folder, hardware, python: process.execPath, pause: 10, startMs: 20_000 }))
    process.env.ZORQEL_TEST_STRATA = at
    app = await launch(fresh)
    await openPage()
    if (i === 0) {
      await expect(card()).toContainText('The AMD driver 31.0.21013.1000 is older than the one that was tested')
      await expect(button('Download and load')).toBeEnabled()
      await shot('local-old-driver')
    } else {
      await expect(card()).toContainText('The processor is too old (Xeon E5-2670 v2)')
      await expect(button('Download and load')).toHaveCount(0)
    }
    if (i === 0) await app.close()
  }
})
