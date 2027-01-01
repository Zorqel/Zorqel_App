import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { advice, isRescue, startFake, type Fake, type Play } from '../fake-server'
import { copySample } from '../sample'
import { actions, launch, newDataDir, type Running } from './launch'

test.describe.configure({ mode: 'serial' })
const dir = newDataDir(), sample = path.join(mkdtempSync(path.join(tmpdir(), 'zorqel-e2e-rescue-')), 'sample')
let fake: Fake, app: Running
const { addConnection, shot } = actions(() => app, () => fake.url)
const status = (text: string) => expect(app.page.getByRole('status').first()).toHaveText(text, { timeout: 25_000 })
/** The model's replies, one after the other, also across a fresh start. */
const ask = async (text: string, ...steps: Play[]) => { let at = 0; fake.main = () => steps[at++] ?? { text: 'Done.' }; await app.page.getByLabel('Task', { exact: true }).fill(text); await app.page.keyboard.press('Enter') }
const edit = (oldString: string, newString: string): Play => ({ tool: 'edit', args: { path: 'src/cart.js', oldString, newString } })
const run = (command = 'node --test'): Play => ({ tool: 'shell', args: { command, description: 'd' } })
const panel = () => app.page.getByRole('region', { name: 'Rescue mode' })
const newTask = () => app.page.getByRole('button', { name: 'New task', exact: true }).click()
const undo = async () => { await app.page.getByRole('button', { name: 'Undo all' }).click(); await app.page.getByRole('dialog').getByRole('button', { name: 'Undo', exact: true }).click(); await expect(app.page.locator('.status')).toContainText('Changes undone') }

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
})
test.afterAll(async () => { await app?.close(); await fake?.close() })

test('settings hold the limits of rescue mode', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Brain' }).click()
  await page.getByLabel('Per task, US dollars').fill('0.25')
  await expect(page.getByLabel('Rescues per task')).toHaveValue('3')
  await expect(page.getByLabel('Different fixes after which the same command still fails')).toHaveValue('3')
  await expect(page.getByLabel(/^Final check/)).not.toBeChecked()
  await page.getByLabel('Rescues per task').fill('4')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await shot('brain-limits')
  await page.getByRole('button', { name: 'Brain', exact: true }).click()
})

test('a normal task never asks the rescue model', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Add rescue model' }).click()
  await page.getByRole('dialog').getByLabel('Rescue model').selectOption({ label: 'text-only' })
  await shot('brain-pick')
  await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Rescue: text-only' })).toBeVisible()
  await ask('The tests fail. Fix it.', run(), edit('let i = 1', 'let i = 0'), edit('sum >= 100', 'sum > 100'), run(), { text: 'Fixed `total()` in `src/cart.js`. All tests pass.' })
  await status('Finished')
  await expect(panel()).toContainText('0 of 4 rescues used')
  await expect(panel().locator('.phase')).toHaveCount(0)
  expect(fake.seen.filter((s) => s.body?.model === 'text-only')).toHaveLength(0)
  await undo()
})

test('a stuck model gets one report and one message, and the screen shows everything', async () => {
  const { page } = app
  let release = () => {}
  const wait = new Promise<void>((r) => { release = r })
  fake.rescue = async () => { await wait; return advice({ cause: 'The loop starts at 1 and skips the first item', approach: 'Start the loop at 0 and compare with more than 100', first_step: 'Edit the for line in src/cart.js', check: 'All four tests pass' }) }
  await newTask()
  await ask('The tests fail. Fix it.', run(), edit('let i = 1', 'let i = 2'), run(), edit('let i = 2', 'let i = 3'), run(), edit('let i = 3', 'let i = 4'), run(), edit('let i = 4', 'let i = 0'), edit('sum >= 100', 'sum > 100'), run(), { text: 'Fixed.' })
  await expect(panel().locator('.phase')).toHaveText('Asking reviewer', { timeout: 25_000 })
  await expect(page.locator('.live')).toContainText('Asking reviewer')
  await expect(panel().getByRole('button', { name: 'Ask reviewer now' })).toBeDisabled()
  await shot('rescue-asking')
  release()
  await status('Finished')
  await expect(panel().locator('.phase')).toHaveText('Solved')
  await expect(panel()).toContainText('1 of 4 rescues used')
  await expect(panel()).toContainText(/still fails after 3 different fix attempts|The same error came back 3 times/)
  await expect(panel()).toContainText('120 tokens, no cloud cost')
  await panel().getByText('Answer', { exact: true }).click()
  await expect(panel()).toContainText('The loop starts at 1 and skips the first item')
  await panel().getByRole('button', { name: 'Report', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('What was tried, and the result')
  await shot('rescue-report')
  await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click()
  await panel().getByRole('button', { name: 'Message to the main model' }).click()
  await expect(page.getByRole('dialog')).toContainText('The current approach is not working because')
  await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeVisible()
  await expect(page.getByText('Tests show only what they check.')).toBeVisible()
  await shot('rescue-solved')
  expect(fake.seen.filter((s) => isRescue(s.body))).toHaveLength(1)
  expect(readFileSync(path.join(sample, 'src/cart.js'), 'utf8')).toContain('sum > 100')
  await undo()
})

test('asks by hand, and asks the user when nothing helped', async () => {
  const { page } = app
  fake.rescue = () => advice()
  await newTask()
  await ask('Look around.', run('node -e "setTimeout(() => {}, 2500)"'), { text: 'I looked.' })
  await page.getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 })
  await panel().getByRole('button', { name: 'Ask reviewer now' }).click()
  await status('Finished')
  await expect(panel()).toContainText('You asked for help.')
  // Without a rescue model: one hint, then the user decides.
  await newTask()
  await page.getByRole('button', { name: 'Rescue: text-only' }).click()
  await page.getByRole('dialog').getByLabel('Rescue model').selectOption({ label: 'None' })
  await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click()
  await ask('Read.', ...Array(6).fill({ tool: 'read', args: { path: 'src/cart.js' } }))
  const card = page.getByRole('region', { name: 'Your decision' })
  await expect(card).toContainText('The model is still stuck', { timeout: 20_000 })
  await expect(card.getByRole('button', { name: 'Hand over' })).toBeDisabled()
  await shot('rescue-decision')
  await card.getByRole('button', { name: 'Stop the task' }).click()
  await status('Stopped')
  await expect(page.getByRole('region', { name: 'Noticed by Zorqel' })).toContainText('Repeated call')
})

test('a permission given during a task holds, and rescues are still there after a restart', async () => {
  fake.main = undefined
  await newTask()
  await ask('Say hello.', run('echo hello'))
  await app.page.getByRole('button', { name: 'Always allow' }).click({ timeout: 20_000 })
  await status('Finished')
  await app.page.getByRole('button', { name: 'Project settings' }).click()
  await expect(app.page.getByRole('dialog').getByLabel('Run commands')).toHaveValue('always')
  await app.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await app.page.getByRole('button', { name: 'Tools', exact: true }).click()
  await app.page.getByLabel('Permission for Run commands').selectOption('ask')
  await shot('brain-tools')
  await app.page.getByRole('button', { name: 'Done', exact: true }).click()
  await newTask()
  await ask('Say hello.', run('echo hello'))
  await app.page.getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 })
  await status('Finished')
  await expect(app.page.locator('.status')).toContainText('Took')
  expect(app.errors).toEqual([])
  await app.close()
  app = await launch(dir)
  await app.page.getByRole('button', { name: 'Brain', exact: true }).click()
  await app.page.locator('.chat-item', { hasText: 'The tests fail' }).first().click()
  await expect(panel().locator('.phase')).toHaveText('Solved')
  await app.page.getByRole('button', { name: 'Settings', exact: true }).click()
  await app.page.getByRole('tab', { name: 'Brain' }).click()
  await expect(app.page.getByLabel('Per task, US dollars')).toHaveValue('0.25')
  await expect(app.page.getByLabel('Rescues per task')).toHaveValue('4')
})
