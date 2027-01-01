import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { CARD, strataKit } from '../strata-kit'
import { launch, type Running } from './launch'

// Settings, Models, sharing. It stays on 127.0.0.1, so Windows asks nothing.
test.describe.configure({ mode: 'serial' })
const dir = mkdtempSync(path.join(tmpdir(), 'zh-'))
let kit: Awaited<ReturnType<typeof strataKit>>, app: Running, key = '', address = ''
const card = () => app.page.getByRole('region', { name: 'Sharing' })
const button = (name: string) => card().getByRole('button', { name, exact: true })
const shot = (name: string) => app.page.screenshot({ path: `test-results/shots/${name}.png` })
const openPage = async () => { await app.page.getByRole('button', { name: 'Settings', exact: true }).click(); await app.page.getByRole('tab', { name: 'Models' }).click() }
const status = (page: string, k = key) => fetch(address + page, { headers: { authorization: `Bearer ${k}` } }).then((r) => r.status, () => 0)
/** The same message as a click on the X. */
const windows = (what: string) => execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${app.child.pid}).${what}`], { encoding: 'utf8' }).trim()
const clickX = () => windows('CloseMainWindow()')
/** Zorqel is opened a second time, and the first one shows its window again. */
const openAgain = async () => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  spawn(path.resolve('node_modules/electron/dist/electron.exe'), ['.', `--user-data-dir=${dir}`], { env, stdio: 'ignore' })
  await expect.poll(hidden, { timeout: 15_000 }).toBe(false)
}
const hidden = () => windows('MainWindowHandle') === '0'

test.beforeAll(async () => {
  kit = await strataKit(['1.0.0'])
  const standIn = path.join(kit.dir, 'stand-in.json')
  writeFileSync(standIn, JSON.stringify({ releases: kit.releases, models: kit.options.models, folder: kit.options.folder, hardware: CARD, python: process.execPath, pause: 10, startMs: 20_000, networks: [{ id: 'Ethernet', address: '127.0.0.1', encrypted: false }] }))
  process.env.ZORQEL_TEST_STRATA = standIn
  app = await launch(dir)
})
test.afterAll(async () => { await app?.kill(); delete process.env.ZORQEL_TEST_STRATA; await kit?.close(); for (const d of [kit.dir, dir]) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

test('is not offered before a model is installed, and is off after that', async () => {
  await openPage()
  await expect(app.page.getByRole('button', { name: 'Download and load', exact: true })).toBeVisible()
  await expect(card()).toHaveCount(0)
  await app.page.evaluate((folder) => (window as any).zorqel.invoke('strata.install', { folder, reuse: true }), kit.files)
  await expect(card()).toContainText('Off', { timeout: 30_000 })
  await expect(card()).toContainText('Ethernet (127.0.0.1)')
})

test('explains the network, the firewall and the tray before it is turned on', async () => {
  await button('Turn on sharing').click()
  const d = app.page.getByRole('dialog')
  for (const text of ['not encrypted', 'Windows may ask', 'changes nothing in the firewall', 'closing the window does not end Zorqel']) await expect(d).toContainText(text)
  await shot('share-ask')
  await d.getByRole('button', { name: 'Cancel' }).click()
  await expect(card()).toContainText('Off')
  await button('Turn on sharing').click()
  await d.getByRole('button', { name: 'Turn on', exact: true }).click()
  await expect(card()).toContainText('http://127.0.0.1:')
  address = (await card().locator('.mono').first().innerText()).trim()
  await expect(card()).not.toContainText('zorqel-')
  await button('Show').click()
  await expect(button('Hide')).toBeVisible()
  key = (await card().locator('.mono').nth(1).innerText()).trim()
  expect(key).toMatch(/^zorqel-.{40,}$/)
  // Only the installed app can do this.
  await expect(card()).not.toContainText('Start Zorqel with Windows')
})

test('shows which device uses it', async () => {
  await expect(card()).toContainText('No device has used it')
  expect(await status('/models')).toBe(200)
  await expect(card().getByRole('list', { name: 'Devices' })).toContainText('Used just now')
  await shot('share-on')
  await app.page.getByRole('button', { name: 'Back to chat' }).click()
  await expect(app.page.getByText('Your model is shared')).toBeVisible()
})

test('goes on without a window, and comes back when Zorqel is opened again', async () => {
  clickX()
  await expect.poll(hidden).toBe(true)
  expect(app.child.exitCode).toBeNull()
  expect(await status('/models')).toBe(200)
  await openAgain()
})

test('a new key locks out the old one', async () => {
  await openPage()
  await button('New key').click()
  await app.page.getByRole('dialog').getByRole('button', { name: 'Use this key' }).click()
  await expect.poll(() => status('/models')).toBe(401)
  await button('Show').click()
  await expect(button('Hide')).toBeVisible()
  const next = (await card().locator('.mono').nth(1).innerText()).trim()
  expect(await status('/models', next)).toBe(200)
  key = next
})

test('takes the port and the key of the user', async () => {
  await button('New key').click()
  const d = app.page.getByRole('dialog')
  await d.getByLabel('My own key').click()
  await d.getByLabel('Your key').fill('too-short')
  await d.getByRole('button', { name: 'Use this key' }).click()
  await expect(d.getByRole('alert')).toContainText('at least 16 characters')
  await d.getByLabel('Your key').fill('My-own_Key.2027!')
  await shot('share-key')
  await d.getByRole('button', { name: 'Use this key' }).click()
  await expect(d).toHaveCount(0)
  key = 'My-own_Key.2027!'
  await expect.poll(() => status('/models')).toBe(200)
  const port = Number(new URL(address).port) + 211
  await card().getByLabel('Port').fill(String(port))
  await button('Save the port').click()
  await expect(card()).toContainText(`http://127.0.0.1:${port}/v1`)
  expect(await status('/models')).toBe(0)
  address = `http://127.0.0.1:${port}/v1`
  expect(await status('/models')).toBe(200)
  await shot('share-port')
})

test('another Zorqel sees how the shared model is doing, but only with the key', async () => {
  // The same Zorqel takes the place of the other device.
  await app.page.getByRole('tab', { name: 'Connections' }).click()
  await app.page.getByRole('button', { name: 'Add connection' }).click()
  const d = app.page.getByRole('dialog')
  await d.getByLabel('Name', { exact: true }).fill('Desktop device')
  await d.getByLabel('Base URL').fill(address)
  await d.getByLabel(/^API key/).fill(key)
  await d.getByRole('button', { name: 'Save' }).click()
  await app.page.getByRole('region', { name: 'Desktop device' }).getByRole('button', { name: /^Set up/ }).click()
  const monitor = app.page.getByRole('dialog').getByRole('region', { name: 'Monitor' })
  await expect(monitor).toContainText('Loaded')
  await expect(monitor).toContainText('14.3 GB of 16.0 GB (90%)')
  await monitor.scrollIntoViewIfNeeded()
  await shot('monitor-remote')
  await app.page.evaluate(() => (window as any).zorqel.invoke('share.newKey', {}))
  await expect(monitor.getByRole('alert')).toContainText('did not accept the API key')
  await expect(monitor).not.toContainText('14.3 GB')
  await app.page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await app.page.getByRole('tab', { name: 'Models' }).click()
})

test('without sharing, a loaded model keeps Zorqel next to the clock, and without one closing the window ends it', async () => {
  await button('Turn off sharing').click()
  await expect(button('Turn on sharing')).toBeVisible()
  expect(await status('/models')).toBe(0)
  const phase = () => app.page.evaluate(async () => (await (window as any).zorqel.invoke('strata.get')).value.phase)
  await expect.poll(phase).toBe('ready')
  await expect(app.page.getByRole('tabpanel')).toContainText('While it is loaded, closing the window does not end Zorqel')
  clickX()
  await expect.poll(hidden).toBe(true)
  expect([app.child.exitCode, await phase()]).toEqual([null, 'ready'])
  // The model is unloaded while there is no window: Zorqel still can be opened.
  await app.page.evaluate(() => (window as any).zorqel.invoke('strata.stop'))
  await expect.poll(phase).toBe('stopped')
  expect(app.child.exitCode).toBeNull()
  await openAgain()
  expect(app.errors).toEqual([])
  const gone = new Promise((r) => app.child.once('exit', r))
  clickX()
  await gone
})
