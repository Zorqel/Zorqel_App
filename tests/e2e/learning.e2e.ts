import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { script, startFake, type Fake, type Play } from '../fake-server'
import { copySample } from '../sample'
import { actions, launch, newDataDir, type Running } from './launch'

test.describe.configure({ mode: 'serial' })
const dir = newDataDir(), sample = path.join(mkdtempSync(path.join(tmpdir(), 'zorqel-e2e-learn-')), 'sample')
let fake: Fake, app: Running
const { addConnection, shot } = actions(() => app, () => fake.url)
const status = (text: string) => expect(app.page.getByRole('status').first()).toHaveText(text, { timeout: 20_000 })
const edit = (oldString: string, newString: string): Play => ({ tool: 'edit', args: { path: 'src/cart.js', oldString, newString } })
const run: Play = { tool: 'shell', args: { command: 'node --test', description: 'd' } }
const FIX = [run, edit('let i = 1', 'let i = 0'), edit('sum >= 100', 'sum > 100'), run]
const ask = async (say: string, ...steps: Play[]) => { await app.page.getByLabel('Task', { exact: true }).fill(`${say} ${script(...steps)}`); await app.page.keyboard.press('Enter') }

test.beforeAll(async () => {
  copySample(sample)
  fake = await startFake(); app = await launch(dir)
  const { page } = app
  await page.getByRole('button', { name: 'Open settings' }).click()
  await addConnection('My device')
  await page.getByRole('button', { name: 'Brain', exact: true }).click()
  await page.getByRole('button', { name: 'Add a project folder' }).click()
  await page.getByRole('dialog').getByLabel('Folder').fill(sample)
  await page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Project settings' }).click()
  await page.getByRole('dialog').getByLabel('Change files').selectOption('always')
  await page.getByRole('dialog').getByLabel('Command to add').fill('node --test')
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('button', { name: 'Progress' }).click()
  await expect(page.getByText('0 of 0 tasks were verified')).toBeVisible()
  await page.getByRole('button', { name: 'New task here' }).click()
})
test.afterAll(async () => { await app?.close(); await fake?.close() })

test('a verified fix becomes a note, which a later task gets', async () => {
  const { page } = app
  await ask('The tests fail.', ...FIX)
  await status('Finished')
  await expect(page.getByText('Verified. "node --test" passed with the final code.')).toBeVisible()
  await expect(page.getByText('Saved a project note')).toBeVisible()
  await page.getByRole('button', { name: 'Accept changes' }).click()
  await expect(page.locator('.status')).toContainText('Changes accepted')
  await page.getByRole('button', { name: 'Notes', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Start the loop in src/cart.js at 0.')
  await page.getByRole('dialog').locator('summary').click()
  await expect(page.getByRole('dialog')).toContainText('failed before the fix and passed after it')
  await shot('learn-notes')
  await page.getByRole('dialog').getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Kind of problem').selectOption('Program logic')
  await page.getByLabel('What works').fill('Start at 0 in src/cart.js, my own words.')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('dialog')).toContainText('edited by you')
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click()

  copySample(sample) // The same mistake again.
  await page.getByRole('button', { name: 'New task here' }).click()
  await ask('It fails again.', ...FIX)
  await status('Finished')
  await expect(page.getByRole('region', { name: 'Notes used' })).toContainText('The cart total is wrong')
  expect(fake.seen.some((s) => JSON.stringify(s.body?.messages ?? '').includes('my own words'))).toBe(true)
  await shot('learn-used')
  await page.getByRole('button', { name: 'Undo all' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Changes undone')
})

test('the progress page counts honestly', async () => {
  const { page } = app
  copySample(sample)
  await page.getByRole('button', { name: 'New task here' }).click()
  await ask('Repair the cart.', ...FIX)
  await status('Finished')
  await page.getByRole('button', { name: 'Accept changes' }).click()
  await expect(page.locator('.status')).toContainText('Changes accepted')
  await page.getByRole('button', { name: 'Progress' }).click()
  await expect(page.getByText('2 of 3 tasks were verified without help from another model')).toBeVisible()
  await expect(page.getByText('With only 3 tasks')).toBeVisible()
  await expect(page.getByRole('table', { name: 'By month' }).locator('tbody tr')).toHaveCount(1)
  await shot('learn-progress')
  expect(app.errors).toEqual([])
})
