import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { CARD, strataKit } from '../strata-kit'
import { actions, launch, type Running } from './launch'

// Settings, Models: several models, with a stand-in for the engine.
test.describe.configure({ mode: 'serial' })
const dir = mkdtempSync(path.join(tmpdir(), 'zm-'))
let kit: Awaited<ReturnType<typeof strataKit>>, app: Running
const { say, shot, replies } = actions(() => app, () => '')
const panel = () => app.page.getByRole('tabpanel'), menus = () => panel().getByRole('group', { name: 'Choose a model' })
const model = () => menus().getByRole('combobox', { name: 'Model' }), version = () => menus().getByRole('combobox', { name: 'Version' })
const button = (name: string) => panel().getByRole('button', { name, exact: true })
const openPage = async () => { await app.page.getByRole('button', { name: 'Settings', exact: true }).click(); await app.page.getByRole('tab', { name: 'Models' }).click() }
const options = async (at: ReturnType<typeof model>) => { await expect(at).toBeVisible(); return at.locator('option').allTextContents() }

test.beforeAll(async () => {
  kit = await strataKit(['1.0.0'])
  const standIn = path.join(kit.dir, 'stand-in.json')
  writeFileSync(standIn, JSON.stringify({ releases: kit.releases, models: kit.several, untested: true, folder: kit.options.folder, hardware: CARD, python: process.execPath, pause: 10, startMs: 20_000, minuteMs: 60_000 }))
  process.env.ZORQEL_TEST_STRATA = standIn
  app = await launch(dir)
})
test.afterAll(async () => { await app?.close(); delete process.env.ZORQEL_TEST_STRATA; await kit?.close(); rmSync(kit.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })

test('two menus show each model and version, how it runs on this PC, and which one is recommended', async () => {
  await openPage()
  expect(await options(model())).toEqual(['Fake', 'Second', 'Third'])
  expect(await options(version())).toEqual(['F, recommended for this PC: Runs well, 195 KB', 'BIG: Runs well, 293 KB'])
  await expect(menus()).toContainText('F: the only one.')
  await expect(panel().getByText('This PC has AMD Radeon RX 7800 XT with 16 GB')).toHaveCount(1)
  await expect(menus()).toContainText('ran on such a graphics card')
  await shot('models-choose')
  await model().selectOption({ label: 'Third' })
  await expect(version()).toHaveValue('inkling/SQ')
  await expect(panel()).toContainText('The part for drafting')
  await expect(panel().getByText('Not tested', { exact: true })).toBeVisible()
  await model().selectOption({ label: 'Fake' })
  await button('Install').click()
  await expect(panel()).toContainText('Ready', { timeout: 30_000 })
})

test('installs another one and uses it, and the first can be chosen again', async () => {
  await version().selectOption({ label: 'BIG: Runs well, 293 KB' })
  await button('Install').click()
  await expect(panel().getByRole('heading', { name: 'Fake, BIG' })).toBeVisible({ timeout: 30_000 })
  await expect(panel().getByRole('region', { name: 'The model on this PC' })).toContainText('Ready', { timeout: 30_000 })
  await expect(version().locator('option')).toHaveText(['F, recommended for this PC: Runs well, 195 KB, installed', 'BIG: Runs well, 293 KB, installed'])
  await shot('models-two')
  await version().selectOption('fake/F')
  await expect(panel().getByRole('region', { name: 'An installed model' })).toContainText('Fake, BIG is in use now')
  await shot('models-other')
  await button('Use this model').click()
  await expect(panel().getByRole('region', { name: 'The model on this PC' })).toContainText('Fake, F', { timeout: 30_000 })
  await expect(panel().getByRole('region', { name: 'The model on this PC' })).toContainText('Ready', { timeout: 30_000 })
  // Chat offers the one in use, and only that one.
  const list = await app.page.evaluate(async () => (await (window as any).zorqel.invoke('models.list')).value.filter((m: any) => m.connectionId === 'built-in').map((m: any) => [m.modelId, m.hidden]))
  expect(list).toEqual(expect.arrayContaining([['fake-qwen', null], ['fake-BIG', 'unused']]))
  await app.page.getByRole('button', { name: 'Back to chat' }).click()
  await say('Hello')
  await expect(replies().last()).toContainText('Hello from 1.0.0', { timeout: 20_000 })
})

test('an installation that was begun can be cancelled, and the model in use goes on', async () => {
  await openPage()
  await model().selectOption({ label: 'Second' })
  kit.net.slow = '/model/'
  await button('Install').click()
  await expect(panel()).toContainText('Downloading the model', { timeout: 15_000 })
  await button('Pause').click()
  await expect(button('Continue the installation')).toBeVisible()
  await expect(panel()).toContainText('Second, Q4: Stopped. What is already downloaded stays')
  kit.net.slow = false
  expect((await app.page.evaluate(async () => (await (window as any).zorqel.invoke('strata.get')).value)).phase, 'the other one goes on').toBe('ready')
  await button('Cancel the installation').click()
  await app.page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(button('Install')).toBeVisible()
  expect(existsSync(path.join(kit.options.folder, 'qwen36'))).toBe(false)
  await app.page.getByRole('button', { name: 'Back to chat' }).click()
})

test('deletes one, and the other stays', async () => {
  await openPage()
  await version().selectOption('fake/BIG')
  await button('Delete').click()
  const dialog = app.page.getByRole('dialog')
  await expect(dialog).toContainText('Your other models stay.')
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(button('Install')).toBeVisible({ timeout: 15_000 })
  await version().selectOption('fake/F')
  await expect(panel().getByRole('region', { name: 'The model on this PC' })).toContainText('Ready')
  expect(app.errors).toEqual([])
})
