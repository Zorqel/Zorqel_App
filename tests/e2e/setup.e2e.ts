import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { script, startFake, type Fake } from '../fake-server'
import { actions, launch, newDataDir, type Running } from './launch'

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
test.describe.configure({ mode: 'serial' })
const dir = newDataDir(), folder = path.join(mkdtempSync(path.join(tmpdir(), 'zorqel-e2e-setup-')), 'shop')
let fake: Fake, app: Running
const { addConnection, shot } = actions(() => app, () => fake.url)
const setup = () => app.page.evaluate(async () => (await (window as any).zorqel.invoke('setup.get')).value)
test.beforeAll(async () => { mkdirSync(folder); writeFileSync(path.join(folder, 'app.py'), 'x = 1\n'); fake = await startFake(); app = await launch(dir, true) })
test.afterAll(async () => { await app?.close(); await fake?.close() })

test('nothing runs before the notice was read, and chats need no setup', async () => {
  const { page } = app
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Open settings' }).click()
  await addConnection('My PC')
  await page.getByRole('button', { name: 'Brain' }).click()
  await page.getByRole('button', { name: 'Add a project folder' }).click()
  await page.getByRole('dialog').getByLabel('Folder').fill(folder)
  await page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
  const notice = page.getByRole('dialog', { name: 'Before Zorqel tests its first work' })
  await expect(notice).toContainText('It tells Microsoft when it was started and ended')
  await expect(notice).toContainText('This cannot be turned off')
  await shot('setup-notice')
  await notice.getByRole('button', { name: 'Not now' }).click()
  await expect(page.getByText('because you have not read the notice')).toBeVisible()
  expect(await setup()).toMatchObject({ notice: true, ready: false })
  await page.getByLabel('Task', { exact: true }).fill(script({ tool: 'shell', args: { command: 'echo hello', description: 'd' } }, { tool: 'write', args: { path: 'a.txt', content: 'x' } }, { text: 'Done.' }))
  await page.keyboard.press('Enter')
  // The command is not even asked for. Writing a file still works.
  await expect(page.getByRole('region', { name: 'Approval' })).toContainText('a.txt', { timeout: 20_000 })
  await page.getByRole('region', { name: 'Approval' }).getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.getByRole('status').first()).toHaveText('Finished', { timeout: 20_000 })
  await expect(page.locator('.tool', { hasText: 'echo hello' })).toContainText('not allowed')
})

test('after the notice the sandbox is tested once, and nothing more is shown', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Read the notice' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'I understand, use the sandbox' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 20_000 })
  await expect(page.getByText('does not run or test anything yet')).toHaveCount(0)
  expect(await setup()).toMatchObject({ notice: false, ready: true })
})

test('Settings shows each part, checks again, repairs, and gives a report without private data', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Sandbox' }).click()
  const parts = page.locator('.setup-list').first().getByRole('listitem')
  await expect(parts).toHaveCount(5)
  for (const [i, state] of ['Ready', 'Ready', 'Ready', 'Ready'].entries()) await expect(parts.nth(i)).toContainText(state)
  await shot('setup-settings')
  for (const name of ['Check again', 'Repair']) { await page.getByRole('button', { name, exact: true }).click(); await expect(page.getByRole('button', { name: 'Check again' })).toBeEnabled({ timeout: 20_000 }) }
  await expect(parts.nth(3)).toContainText('Ready')
  const report = await page.evaluate(async () => (await (window as any).zorqel.invoke('setup.report')).value as string)
  expect(report).toMatch(new RegExp(`Zorqel ${version.replaceAll('.', '\\.')}[\\s\\S]*Real test: ready`))
  expect(report).not.toMatch(/\\Users\\|[A-Z]:\\(?!Windows)/)
  await expect(page.getByText('Tools for your projects')).toBeVisible()
  expect(app.errors).toEqual([])
})

test('the next start asks nothing any more', async () => {
  await app.close()
  app = await launch(dir, true)
  await app.page.getByRole('button', { name: 'Brain' }).click()
  await expect.poll(async () => (await setup()).ready, { timeout: 15_000 }).toBe(true)
  await expect(app.page.getByRole('dialog')).toHaveCount(0)
})
