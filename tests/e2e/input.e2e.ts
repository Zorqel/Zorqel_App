import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { script, startFake, type Fake } from '../fake-server'
import { actions, launch, newDataDir, type Running } from './launch'

// The message box: files in Brain, the internet switch, and speaking. With ZORQEL_VOICE=<folder with a model and en.wav>, the real engine listens to a microphone that plays this file.
test.describe.configure({ mode: 'serial' })
const dir = newDataDir(), root = mkdtempSync(path.join(tmpdir(), 'zi-')), project = path.join(root, 'shop'), real = process.env.ZORQEL_VOICE
const { addConnection, shot } = actions(() => app, () => fake.url)
let fake: Fake, app: Running
const box = () => app.page.locator('#composer'), status = (text: string) => expect(app.page.getByRole('status').first()).toHaveText(text, { timeout: 20_000 })

test.beforeAll(async () => {
  mkdirSync(project)
  writeFileSync(path.join(project, 'a.txt'), 'x')
  process.env.ZORQEL_TEST_ARGS = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', ...(real ? [`--use-file-for-fake-audio-capture=${path.join(real, 'en.wav')}%noloop`] : [])].join('|')
  fake = await startFake(); app = await launch(dir)
  await app.page.getByRole('button', { name: 'Open settings' }).click()
  await addConnection('My device')
  await app.page.getByRole('button', { name: 'Brain', exact: true }).click()
  await app.page.getByRole('button', { name: 'Add a project folder' }).click()
  await app.page.getByRole('dialog').getByLabel('Folder').fill(project)
  await app.page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
  await expect(app.page.getByRole('dialog')).toHaveCount(0)
})
test.afterAll(async () => { delete process.env.ZORQEL_TEST_ARGS; await app?.close(); await fake?.close() })

test('attaches files to a task in Brain', async () => {
  const { page } = app
  await expect(page.getByRole('button', { name: 'Attach files' })).toBeEnabled()
  await page.locator('input[type=file]').setInputFiles([{ name: 'rules.md', mimeType: 'text/markdown', buffer: Buffer.from('The shop is called Rainy Day.') }, { name: 'old.txt', mimeType: 'text/plain', buffer: Buffer.from('not this one') }])
  await expect(page.locator('.composer .files li')).toHaveCount(2)
  await page.getByRole('button', { name: 'Remove old.txt' }).click()
  await shot('brain-attach')
  await box().fill('What is the shop called?')
  await page.keyboard.press('Enter')
  await status('Finished')
  await expect(page.locator('.step.user .files li')).toContainText('rules.md')
  await expect(page.locator('.composer .files li')).toHaveCount(0)
  const sent = JSON.stringify(fake.seen.map((s) => s.body))
  expect([sent.includes('The shop is called Rainy Day.'), sent.includes('not this one')]).toEqual([true, false])
})

/** How visible the row of actions is, from 0 to 1. */
const seen = (at: ReturnType<typeof app.page.locator>) => at.locator('.more').evaluate((e) => Number(getComputedStyle(e).opacity))

test('shows actions under texts only while the mouse is on them, and none under commands', async () => {
  const { page } = app, last = page.locator('.step .said').last()
  await page.mouse.move(2, 2)
  await expect.poll(() => seen(last)).toBe(0)
  await last.hover()
  await expect.poll(() => seen(last)).toBe(1)
  await shot('actions-brain')
  await last.getByRole('button', { name: 'Quote' }).click()
  await expect(box()).toHaveValue(/^> Reply to: /)
  await page.locator('.step.user .said').first().getByRole('button', { name: 'Use again' }).click()
  await expect(box()).toHaveValue('What is the shop called?')
  await box().fill(script({ tool: 'shell', args: { command: 'echo hi', description: 'd' } }))
  await page.keyboard.press('Enter')
  await page.getByRole('region', { name: 'Approval' }).getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 })
  await status('Finished')
  await expect(page.locator('.step .tool')).toHaveCount(1)
  await expect(page.locator('.step:has(.tool) .actions')).toHaveCount(0)
  // In Chat, with more of them.
  await page.getByRole('button', { name: 'Chat', exact: true }).click()
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click()
  await box().fill('Hello **Zorqel**')
  await page.keyboard.press('Enter')
  const reply = page.locator('.entry.assistant .said').last()
  await expect(reply.locator('.actions')).toHaveCount(1, { timeout: 15_000 })
  await page.mouse.move(2, 2)
  await expect.poll(() => seen(reply)).toBe(0)
  await reply.hover()
  await expect.poll(() => seen(reply)).toBe(1)
  await expect(reply.locator('.facts')).toContainText(/20 tokens/)
  await expect(reply.locator('.facts')).not.toContainText(/\$|cost/i)
  await shot('actions-chat')
  // Only the marked part is quoted.
  await reply.locator('strong').dblclick()
  await reply.getByRole('button', { name: 'Quote' }).click()
  await expect(box()).toHaveValue('> Zorqel\n\n')
  // Reading aloud can be stopped, and the row stays in sight while it reads.
  const aloud = reply.getByRole('button', { name: 'Read aloud' })
  if (await aloud.count()) { await aloud.click(); await expect(reply.getByRole('button', { name: 'Stop reading' })).toBeVisible(); await page.mouse.move(2, 2); await expect.poll(() => seen(reply)).toBe(1); await reply.getByRole('button', { name: 'Stop reading' }).click() }
  await reply.hover()
  await reply.getByRole('button', { name: 'Continue in a new chat' }).click()
  await expect(page.locator('header.top h1')).toContainText('(continued)')
  await expect(page.locator('.entry')).toHaveCount(2)
  expect(app.errors).toEqual([])
  await page.getByRole('button', { name: 'Brain', exact: true }).click()
})

test('turns the internet of the sandbox on and off, and says what that means', async () => {
  const { page } = app, d = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Tools', exact: true }).click()
  const net = d.getByLabel('Internet in the sandbox', { exact: true }).locator('select')
  await expect(net).toHaveValue('offline')
  await expect(d).not.toContainText('could send files of the project away')
  await net.selectOption('online')
  await expect(d).toContainText('could send files of the project away')
  await shot('brain-online')
  await d.getByRole('button', { name: 'Done' }).click()
  await page.getByRole('button', { name: 'Project settings' }).click()
  await expect(d.getByLabel(/^Online: commands/)).toBeChecked()
  await d.getByLabel(/^Online: commands/).uncheck()
  await d.getByRole('button', { name: 'Save' }).click()
  await page.getByRole('button', { name: 'Tools', exact: true }).click()
  await expect(net).toHaveValue('offline')
  await d.getByRole('button', { name: 'Done' }).click()
})

test('offers voice input in Chat and Brain, and says what is downloaded', async () => {
  const { page } = app, d = page.getByRole('dialog')
  for (const place of ['Brain', 'Chat']) {
    await page.getByRole('button', { name: place, exact: true }).click()
    await page.getByRole('button', { name: 'Speak', exact: true }).click()
    await expect(d).toContainText('nothing is sent, and no recording is kept')
    await expect(d).toContainText('Licence: MIT')
    await expect(d.getByRole('button', { name: 'Download' })).toBeEnabled()
    if (place === 'Chat') await shot('voice-setup')
    await d.getByRole('button', { name: 'Close' }).last().click()
  }
  expect(app.errors).toEqual([])
})

test('writes down what was said, and sends nothing by itself', async () => {
  test.skip(!real || !existsSync('vendor/voice/helper.mjs'), 'needs the model for speech')
  test.setTimeout(90_000)
  await app.close()
  mkdirSync(path.join(dir, 'voice'), { recursive: true })
  for (const f of ['encoder.int8.onnx', 'decoder.int8.onnx', 'tokens.txt']) copyFileSync(path.join(real!, `base-${f}`), path.join(dir, 'voice', `base-${f}`))
  app = await launch(dir)
  const { page } = app, before = fake.seen.length
  await box().fill('Hello.')
  await page.getByRole('button', { name: 'Speak', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Stop speaking' })).toContainText('0:08', { timeout: 15_000 })
  await shot('voice-on')
  await page.getByRole('button', { name: 'Stop speaking' }).click()
  await expect(box()).toHaveValue(/^Hello\. .*snake game in Python/i, { timeout: 40_000 })
  expect(fake.seen.length).toBe(before)
  // Esc throws it away.
  await page.getByRole('button', { name: 'Speak', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Stop speaking' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Speak', exact: true })).toBeEnabled()
  await expect(box()).toHaveValue(/^Hello\. .*snake/i)
  expect(app.errors).toEqual([])
})
