import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { KEY, startFake, type Fake } from '../fake-server'
import { actions, launch, newDataDir, type Running } from './launch'

test.describe.configure({ mode: 'serial' })
const dir = newDataDir()
let fake: Fake, app: Running
test.beforeAll(async () => { fake = await startFake(); app = await launch(dir) })
test.afterAll(async () => { await app?.close(); await fake?.close() })
const { addConnection, finished, replies, say, shot } = actions(() => app, () => fake.url)

test('the window is locked down', async () => {
  const { page } = app
  const r = await page.evaluate(async () => {
    const refused = async (work: () => unknown) => { try { await work(); return false } catch { return true } }
    const w = window as any
    return {
      node: typeof w.require + typeof w.process + typeof w.module, bridge: Object.keys(w.zorqel).sort(), origin: location.origin,
      network: await refused(() => fetch('https://example.com')), // The debugger exempts its own calls from the content policy, so this runs from a normal page timer.
      evaluation: await new Promise((r) => setTimeout(() => { try { (0, eval)('1'); r(false) } catch { r(true) } }, 50)),
      unknown: await refused(() => w.zorqel.invoke('no.such.channel')), bad: await w.zorqel.invoke('chats.remove', { x: 1 }),
      file: await refused(() => fetch('file:///C:/Windows/win.ini')), outside: (await fetch('app://zorqel/..%5C..%5Cpackage.json')).status,
      popup: window.open('https://example.com') === null, csp: (await fetch('/index.html')).headers.get('content-security-policy')
    }
  })
  expect(r).toMatchObject({ node: 'undefinedundefinedundefined', bridge: ['invoke', 'onEvent'], origin: 'app://zorqel', network: true, evaluation: true, unknown: true, bad: { ok: false }, file: true, outside: 404, popup: true })
  expect(r.csp).toContain("default-src 'none'")
  app.errors.length = 0 // The refusals above are reported as errors on purpose.
})

test('connects a local model and a second server with a key', async () => {
  const { page } = app
  await shot('welcome')
  await page.getByRole('button', { name: 'Open settings' }).click()
  await addConnection('My device')
  await addConnection('With key', KEY)
  await expect(page.getByRole('region', { name: 'With key' }).getByText('small-model')).toBeVisible()
  await page.getByRole('region', { name: 'My device' }).getByRole('button', { name: 'Test' }).click()
  await expect(page.getByText('Connected. 2 models available.')).toBeVisible()
  await shot('settings')
  await page.getByRole('region', { name: 'My device' }).getByRole('button', { name: 'Details for small-model' }).click()
  await expect(page.getByLabel('Context size (tokens)')).toHaveValue('8192')
  await expect(page.getByRole('main').getByText(/training/i)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('chats, stops, retries, edits and switches model', async () => {
  const { page } = app
  await page.keyboard.press('Control+n')
  await say('Hello Zorqel')
  await expect(replies().last()).toContainText('Reply to: Hello Zorqel'); await finished()
  // The user wants no tokens and costs next to the messages, whatever the model.
  await expect(page.locator('.entry .margin').last()).toContainText('took')
  for (const m of await page.locator('.entry .margin').allInnerTexts()) expect(m).not.toMatch(/token|cost|\$| in, /i)
  await expect(page.locator('header.top')).not.toContainText(/cost|\$/i)
  await expect(replies().last()).toContainText('took')
  await replies().last().getByRole('button', { name: 'Retry' }).click()
  await expect(replies().last()).toContainText('2 of 2'); await finished()
  await page.locator('.entry.user').getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Edit message').fill('Edited question')
  await page.getByRole('button', { name: 'Send again' }).click()
  await expect(replies().last()).toContainText('Reply to: Edited question'); await finished()
  const second = await page.getByLabel('Model').locator('optgroup[label="With key"] option').first().getAttribute('value')
  await page.getByLabel('Model').selectOption(second!)
  await say('SLOW')
  await expect(replies().last()).toContainText('word5')
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(replies().last()).toContainText('Stopped before it finished.')
  expect(fake.seen.at(-1)!.headers.authorization).toBe(`Bearer ${KEY}`)
  await say('RATE')
  await expect(replies().last()).toContainText('Try again in 7 seconds')
})

test('shows rich text safely, and previews without access to anything', async () => {
  const { page } = app
  await say('MARKDOWN')
  const last = replies().last()
  await expect(last.locator('table td')).toHaveCount(2); await finished()
  await expect(last.locator('.hljs-keyword').first()).toBeVisible()
  await expect(last.locator('img, script')).toHaveCount(0)
  await last.getByRole('button', { name: 'Preview' }).click()
  const frame = page.frameLocator('iframe[title=Preview]')
  await expect(frame.locator('#p')).toHaveText('ran')
  await expect(frame.locator('body')).toHaveAttribute('data-parent', 'blocked')
  await expect(frame.locator('body')).toHaveAttribute('data-network', 'blocked')
  expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined()
  await last.getByRole('button', { name: 'Copy' }).first().click()
  await expect(last.getByRole('button', { name: 'Copied' })).toBeVisible()
  await shot('preview')
  await page.getByRole('button', { name: 'Close preview' }).click()
  app.errors.length = 0 // The preview's blocked request is reported as an error on purpose.
})

test('keeps everything after a normal restart and after a crash', async () => {
  expect(app.errors).toEqual([])
  await app.page.evaluate(() => { setTimeout(() => { location.href = 'https://example.com' }) })
  await app.page.waitForTimeout(400)
  expect(await app.page.evaluate(() => location.origin), 'the window cannot leave the app').toBe('app://zorqel')
  await app.close()
  app = await launch(dir)
  await app.page.locator('.chat-item', { hasText: 'Hello Zorqel' }).click()
  await expect(replies().first()).toContainText('Reply to: Edited question')
  await say('after restart'); await expect(replies().last()).toContainText('Reply to: after restart'); await finished()
  expect(fake.seen.at(-1)!.headers.authorization, 'the saved key still works').toBe(`Bearer ${KEY}`)
  await say('SLOW'); await expect(replies().last()).toContainText('word60')
  await app.kill()
  app = await launch(dir)
  await app.page.locator('.chat-item', { hasText: 'Hello Zorqel' }).click()
  await expect(replies().last()).toContainText('Stopped before it finished.')
  await expect(replies().last()).toContainText('word1 ')
})

test('never writes the key to disk', async () => {
  await app.close()
  const walk = (at: string): string[] => readdirSync(at).flatMap((f) => { const p = path.join(at, f); return statSync(p).isDirectory() ? walk(p) : [p] })
  const files = walk(dir)
  expect(files.some((f) => f.endsWith('keys.json'))).toBe(true)
  for (const f of files) { const data = readFileSync(f); for (const k of [KEY, Buffer.from(KEY).toString('base64').slice(0, 20)]) expect(data.includes(k), f).toBe(false) }
})
