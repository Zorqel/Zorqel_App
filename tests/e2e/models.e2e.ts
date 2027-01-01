import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
const open = async (at: ReturnType<typeof model>) => { await at.click(); return app.page.locator('.picker [role=option]') }
const choose = async (at: ReturnType<typeof model>, label: string) => { await open(at); await app.page.locator('.picker [role=option]').filter({ has: app.page.getByText(label, { exact: true }) }).click() }
/** Name, tags and icon of each entry. */
const entries = async (at: ReturnType<typeof model>) => { const list = await open(at); const all = await list.evaluateAll((li) => li.map((x) => [x.querySelector('.name > span')!.textContent, [...x.querySelectorAll('.tag')].map((t) => t.textContent).join(', '), x.querySelector('svg.level')?.getAttribute('aria-label') ?? ''])); await app.page.keyboard.press('Escape'); return all }

test.beforeAll(async () => {
  kit = await strataKit(['1.0.0'])
  const standIn = path.join(kit.dir, 'stand-in.json')
  writeFileSync(standIn, JSON.stringify({ releases: kit.releases, models: kit.several, folder: kit.options.folder, hardware: CARD, python: process.execPath, pause: 10, startMs: 20_000, minuteMs: 60_000, ownFile: path.join(kit.dir, 'own', 'My-Model-Q4.gguf') }))
  mkdirSync(path.join(kit.dir, 'own'))
  writeFileSync(path.join(kit.dir, 'own', 'My-Model-Q4.gguf'), Buffer.alloc(190_000, 'x'))
  process.env.ZORQEL_TEST_STRATA = standIn
  app = await launch(dir)
})
test.afterAll(async () => { await app?.close(); delete process.env.ZORQEL_TEST_STRATA; await kit?.close(); rmSync(kit.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })

test('two menus show every model and version, with an icon for this device, and those that fit come first', async () => {
  await openPage()
  await expect(model()).toContainText('Fake')
  expect(await entries(model())).toEqual([['Fake', '', ''], ['Second', '', ''], ['Third', '', '']])
  expect(await entries(version())).toEqual([['F', 'Recommended', 'Fits on the graphics card'], ['BIG', '', 'Shares graphics memory and RAM'], ['HUGE', '', 'Does not fit on this device']])
  await open(version())
  await shot('models-choose')
  // With the keyboard: down to the last one, which cannot be installed.
  await app.page.keyboard.press('End')
  await app.page.keyboard.press('Enter')
  await expect(version()).toContainText('HUGE')
  await expect(panel()).toContainText('That does not fit.')
  await expect(button('Download and load')).toHaveCount(0)
  await choose(model(), 'Third')
  await expect(version()).toContainText('SQ')
  await expect(panel()).toContainText('The part for drafting')
  await choose(model(), 'Fake')
  await expect(version()).toContainText('F')
  await button('Download and load').click()
  await expect(panel()).toContainText('Ready', { timeout: 30_000 })
})

test('installs another one and uses it, and the first can be chosen again', async () => {
  await choose(version(), 'BIG')
  await button('Download and load').click()
  await expect(panel().getByRole('heading', { name: 'Fake, BIG' })).toBeVisible({ timeout: 30_000 })
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Ready', { timeout: 30_000 })
  expect((await entries(version())).map((e) => e.slice(0, 2))).toEqual([['F', 'Recommended, Downloaded'], ['BIG', 'In use, Downloaded'], ['HUGE', '']])
  await shot('models-two')
  await choose(version(), 'F')
  await expect(panel().getByRole('region', { name: 'An installed model' })).toContainText('Fake, BIG is in use now')
  await shot('models-other')
  await button('Load model').click()
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Fake, F', { timeout: 30_000 })
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Ready', { timeout: 30_000 })
  // Chat offers the one in use, and only that one.
  const list = await app.page.evaluate(async () => (await (window as any).zorqel.invoke('models.list')).value.filter((m: any) => m.connectionId === 'built-in').map((m: any) => [m.modelId, m.hidden]))
  expect(list).toEqual(expect.arrayContaining([['fake-qwen', null], ['fake-BIG', 'unused']]))
  await app.page.getByRole('button', { name: 'Back to chat' }).click()
  await say('Hello')
  await expect(replies().last()).toContainText('Hello from 1.0.0', { timeout: 20_000 })
})

test('an installation that was begun can be cancelled, and the model in use goes on', async () => {
  await openPage()
  await choose(model(), 'Second')
  kit.net.slow = '/model/'
  await button('Download and load').click()
  await expect(panel()).toContainText('Downloading the model', { timeout: 15_000 })
  await button('Pause').click()
  await expect(button('Continue the installation')).toBeVisible()
  await expect(panel()).toContainText('Second, Q4: Stopped. What is already downloaded stays')
  kit.net.slow = false
  expect((await app.page.evaluate(async () => (await (window as any).zorqel.invoke('strata.get')).value)).phase, 'the other one goes on').toBe('ready')
  await button('Cancel the installation').click()
  await app.page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(button('Download and load')).toBeVisible()
  expect(existsSync(path.join(kit.options.folder, 'qwen36'))).toBe(false)
  await app.page.getByRole('button', { name: 'Back to chat' }).click()
})

test('deletes one, and the other stays', async () => {
  await openPage()
  await choose(version(), 'BIG')
  await button('Delete').click()
  const dialog = app.page.getByRole('dialog')
  await expect(dialog).toContainText('Your other models stay.')
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(button('Download and load')).toBeVisible({ timeout: 15_000 })
  await choose(version(), 'F')
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Ready')
  // Deleted, but its files stay: it is still marked, and loads with one click.
  await choose(version(), 'BIG')
  await button('Download and load').click()
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Fake, BIG', { timeout: 30_000 })
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Ready', { timeout: 30_000 })
  await button('Delete').click()
  await dialog.getByLabel(/Also delete the model files/).uncheck()
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(panel().getByRole('region', { name: 'Fake, BIG' })).toContainText('The model is already here', { timeout: 15_000 })
  expect((await entries(version())).map((e) => e.slice(0, 2))).toEqual([['F', 'Recommended, In use, Downloaded'], ['BIG', 'Downloaded'], ['HUGE', '']])
  await shot('models-downloaded')
  await button('Load model').click()
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Fake, BIG', { timeout: 30_000 })
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Ready', { timeout: 30_000 })
  // Again, and now the files go too.
  await button('Delete').click()
  await dialog.getByLabel(/Also delete the model files/).uncheck()
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await button('Delete the files').click()
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(button('Download and load')).toBeVisible({ timeout: 15_000 })
  await choose(version(), 'F')
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Not loaded')
  expect(app.errors).toEqual([])
})

test('takes a model file of the user beside the menus', async () => {
  const mine = () => panel().getByRole('group', { name: 'Your own model files' })
  await mine().getByRole('button', { name: 'Choose a folder' }).click()
  await expect(mine()).toContainText('My-Model-Q4')
  await expect(panel()).toContainText('Nobody checked this file')
  expect((await entries(model())).map((e) => e[0]), 'the menus stay as they are').toEqual(['Fake', 'Second', 'Third'])
  await shot('models-own')
  await button('Load model').click()
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('My-Model-Q4', { timeout: 30_000 })
  await expect(panel().getByRole('region', { name: 'The model on this device' })).toContainText('Ready', { timeout: 30_000 })
  await expect(mine()).toContainText('In use')
  await choose(version(), 'F')
  await expect(panel().getByRole('region', { name: 'An installed model' })).toContainText('Fake, F')
  await mine().getByRole('button', { name: 'My-Model-Q4', exact: true }).click()
  await button('Delete').click()
  await app.page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(mine()).not.toContainText('My-Model-Q4')
  expect(existsSync(path.join(kit.dir, 'own', 'My-Model-Q4.gguf'))).toBe(true)
  expect(app.errors).toEqual([])
})

test('shows the real list on another device with its own icons', async () => {
  await app.close()
  for (const [i, hardware] of [CARD, { ...CARD, cards: [{ ...CARD.cards[0]!, name: 'NVIDIA GeForce RTX 4060', vendor: 'nvidia' as const, driver: '32.0.15.8088', memory: 8 * 1024 ** 3 }], memory: 16 * 1024 ** 3 }].entries()) {
    const at = path.join(kit.dir, `real${i}.json`), fresh = mkdtempSync(path.join(tmpdir(), 'zm-'))
    writeFileSync(at, JSON.stringify({ hardware }))
    process.env.ZORQEL_TEST_STRATA = at
    app = await launch(fresh)
    await openPage()
    // Where the first model does not fit, it begins with one that does.
    if (i === 0) await expect(model()).toContainText('Qwen4 35B A3B'); else { await expect(model()).toContainText('Inkling 2 Mini'); await expect(version().getByRole('img')).toHaveAttribute('aria-label', 'Shares graphics memory and RAM'); await choose(model(), 'Qwen4 35B A3B') }
    expect((await entries(model())).length).toBe(9)
    const list = await entries(version()), order = ['Fits on the graphics card', 'Shares graphics memory and RAM', 'Does not fit on this device'], icons = list.map((e) => order.indexOf(e[2]!))
    expect(icons, 'green, then yellow, then red').toEqual([...icons].sort())
    expect(list.length).toBe(20)
    expect(icons.includes(0), 'a 3 GB smaller card has none that fits').toBe(i === 0)
    await open(version())
    await shot(`models-real-${i}`)
    await app.page.keyboard.press('Escape')
    await open(model())
    await shot(`models-real-list-${i}`)
    if (i === 0) await app.close()
  }
  expect(app.errors).toEqual([])
})
