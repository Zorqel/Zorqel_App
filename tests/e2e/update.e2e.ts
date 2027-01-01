import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { script, startFake, type Fake, type Play } from '../fake-server'
import { actions, launch, newDataDir, type Running } from './launch'

test.describe.configure({ mode: 'serial' })
const FILE = Buffer.alloc(300_000, 'z'), folder = mkdtempSync(path.join(tmpdir(), 'zorqel-e2e-update-'))
let fake: Fake, app: Running, server: Server
const { addConnection, shot } = actions(() => app, () => fake.url), play = (tool: string, args: object): Play => ({ tool, args } as Play)
test.beforeAll(async () => {
  writeFileSync(path.join(folder, 'a.py'), 'print(1)')
  server = createServer((q, r) => { const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; r.end(q.url === '/latest' ? JSON.stringify({ tag_name: 'v9.0.0', draft: false, body: 'Better in every way.', assets: [{ name: 'Zorqel-Setup-9.0.0.exe', size: FILE.length, digest: `sha256:${createHash('sha256').update(FILE).digest('hex')}`, browser_download_url: `${at}/v9.0.0/Zorqel-Setup-9.0.0.exe` }] }) : FILE) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  process.env.ZORQEL_TEST_FEED = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake = await startFake(); app = await launch(newDataDir())
  await app.page.getByRole('button', { name: 'Open settings' }).click()
  await addConnection('My device')
})
test.afterAll(async () => { delete process.env.ZORQEL_TEST_FEED; await app?.close(); await fake?.close(); server?.close() })

test('shows a new version in the sidebar, and gets it only after a click', async () => {
  const { page } = app
  await page.getByRole('tab', { name: 'General' }).click()
  await expect(page.getByRole('button', { name: /Update available/ })).toHaveCount(0)
  await expect(page.getByLabel('Look for updates once a day')).toBeChecked()
  // A packaged Zorqel only ever asks GitHub, so the stand-in is for the build of the development.
  test.skip(!!process.env.ZORQEL_EXE, 'needs the development build')
  await page.getByRole('button', { name: 'Look for updates' }).click()
  await expect(page.getByText('Zorqel 9.0.0 is available.')).toBeVisible()
  await shot('update-settings')
  await page.getByRole('button', { name: /Update available/ }).click()
  const d = page.getByRole('dialog', { name: 'Zorqel 9.0.0' })
  await expect(d).toContainText('Better in every way.')
  await expect(d).toContainText('Your chats, projects, settings and keys stay.')
  await d.getByRole('button', { name: 'Download' }).click()
  await expect(d).toContainText('Downloaded and checked.')
  await shot('update-ready')
  // The last click would close Zorqel and start the file, so it is not pressed here.
  await expect(d.getByRole('button', { name: 'Close and install' })).toBeEnabled()
  await d.getByRole('button', { name: 'Later' }).click()
  await expect(page.getByRole('button', { name: /Update is ready/ })).toBeVisible()
})

test('the logo stands without a name, and the sidebar can be hidden and shown', async () => {
  const { page } = app, side = page.getByRole('navigation', { name: 'Chats' })
  await expect(side.locator('.brand')).toHaveText('')
  expect(await side.locator('.mark').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100)
  await page.getByRole('button', { name: 'Hide the sidebar' }).click()
  await expect(side).toHaveCount(0)
  await shot('sidebar-hidden')
  // It stays like this, also in the settings of the app.
  expect(((await page.evaluate(() => (window as any).zorqel.invoke('settings.get'))) as any).value.sidebar).toBe(false)
  await page.getByRole('button', { name: 'Show the sidebar' }).click()
  await expect(side).toBeVisible()
  await page.keyboard.press('Control+b')
  await expect(side).toHaveCount(0)
  await page.keyboard.press('Control+b')
  await expect(side).toBeVisible()
  await page.getByLabel('Theme').selectOption('dark')
  await shot('logo-dark')
  await page.getByLabel('Theme').selectOption('light')
  await shot('logo-light')
})

test('packages can be allowed for good, and errors can be exported instead of a list of calls', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Brain', exact: true }).click()
  await page.getByRole('button', { name: 'Add a project folder' }).click()
  await page.getByRole('dialog').getByLabel('Folder').fill(folder)
  await page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
  await page.getByLabel('Task', { exact: true }).fill(script(play('shell', { command: 'python -m pip install --quiet --dry-run six' }), { text: 'Done.' }))
  await page.keyboard.press('Enter')
  const card = page.getByRole('region', { name: 'Approval' })
  await expect(card).toContainText('It may install software.')
  await expect(card).toContainText('"Always allow" covers packages for')
  await shot('packages-ask')
  await card.getByRole('button', { name: 'Always allow' }).click()
  await expect(page.getByRole('status').first()).toHaveText('Finished', { timeout: 40_000 })
  await expect(page.getByRole('button', { name: 'Export error logs' })).toBeVisible()
  await expect(page.getByText(/^Log \(/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Tools', exact: true }).click()
  await expect(page.getByRole('dialog').getByLabel('Permission for Install packages')).toHaveValue('always')
  await shot('packages-tools')
  await page.getByRole('dialog').getByLabel('Permission for Install packages').selectOption('ask')
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()
  expect(app.errors).toEqual([])
})
