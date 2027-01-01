import path from 'node:path'
import { expect, test } from '@playwright/test'
import { startFake, type Fake } from '../fake-server'
import { actions, launch, newDataDir, type Running } from './launch'

test.describe.configure({ mode: 'serial' })
let fake: Fake, app: Running
const { addConnection, finished, replies, say, shot } = actions(() => app, () => fake.url)
test.beforeAll(async () => {
  fake = await startFake()
  app = await launch(newDataDir())
  await app.page.getByRole('button', { name: 'Open settings' }).click()
  await addConnection('My device')
  await app.page.keyboard.press('Control+n')
  await say('Hello Zorqel')
  await expect(replies().last()).toContainText('Reply to: Hello Zorqel')
  await finished()
})
test.afterAll(async () => { await app?.close(); await fake?.close() })

test('attaches text, PDF and image files', async () => {
  const { page } = app
  const stream = 'BT /F1 18 Tf 20 100 Td (Invoice total 42 euro) Tj ET'
  const parts = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${stream.length}>>stream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>']
  let pdf = '%PDF-1.4\n'
  const at = parts.map((p, i) => { const o = pdf.length; pdf += `${i + 1} 0 obj${p}endobj\n`; return o })
  const xref = pdf.length
  pdf += `xref\n0 6\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const input = page.locator('.composer input[type=file]')
  await input.setInputFiles([{ name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) }, { name: 'code.ts', mimeType: 'text/plain', buffer: Buffer.from('const answer = 42') }, { name: 'dot.png', mimeType: 'image/png', buffer: png }])
  await expect(page.locator('.composer .files li')).toHaveCount(3)
  await input.setInputFiles([{ name: 'app.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 1, 2]) }])
  await expect(page.getByRole('alert').last()).toContainText('not a text, PDF or image file')
  await say('Read these')
  await expect(replies().last()).toContainText('Invoice total 42 euro'); await finished()
  await expect(page.locator('.entry.user').last().locator('img')).toBeVisible()
  expect(fake.seen.findLast((s) => s.body)!.body.messages.at(-1).content[0].image_url.url).toMatch(/^data:image\/png;base64,iVBOR/)
})

test('asks before a tool runs', async () => {
  const { page } = app
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: 'Tools' }).click()
  await page.getByRole('button', { name: 'Add tool server' }).click()
  await page.getByLabel('Name', { exact: true }).fill('test')
  await page.getByLabel('Program', { exact: true }).fill(process.execPath)
  await page.getByLabel('Arguments, one per line').fill(path.resolve('tests/mcp-server.mjs'))
  await page.getByRole('button', { name: 'Save and start' }).click()
  await expect(page.getByText('Ready · 2 tools')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Back to chat' }).click()
  await say('TOOL')
  const ask = page.getByRole('dialog', { name: 'Allow this tool?' })
  await expect(ask).toContainText('"text": "hello"')
  // Two test windows are open at once, so this checks the focused element rather than window focus.
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Deny')
  await shot('approval')
  await expect(ask.locator('footer button')).toHaveText(['Deny', 'Always allow', 'Allow'])
  await ask.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(replies().last()).toContainText('Tool said: echo hello'); await finished()
  await say('TOOL')
  await ask.getByRole('button', { name: 'Always allow' }).click()
  await expect(ask).toHaveCount(0); await finished()
  await page.keyboard.press('Control+n')
  await say('TOOL')
  await expect(replies().last()).toContainText('Tool said: echo hello'); await finished()
  await say('TOOL SHOUT')
  await expect(replies().last(), 'covers the other tools of the server too').toContainText('Tool said: HELLO'); await finished()
  await expect(replies().last()).toContainText('took')
  await expect(page.locator('.top .total')).toHaveText('Context 120 / 8,192 (1%)')
  await page.getByRole('button', { name: 'Tools: 1' }).click()
  const menu = page.getByRole('dialog', { name: 'Tools' })
  await expect(menu.getByLabel('Permission for test')).toHaveValue('always')
  await shot('tool-menu')
  await menu.getByLabel('Permission for test').selectOption('ask')
  await menu.getByRole('button', { name: 'Done', exact: true }).click()
  await say('TOOL')
  await ask.getByRole('button', { name: 'Deny' }).click(); await finished()
  await page.getByRole('button', { name: 'Tools: 1' }).click()
  await menu.getByLabel('Permission for test').selectOption('here')
  await menu.getByRole('button', { name: 'Done', exact: true }).click()
  await say('TOOL')
  await expect(replies().last()).toContainText('Tool said: echo hello'); await finished()
  await page.getByRole('button', { name: 'Tools: 1' }).click()
  await menu.getByRole('checkbox').click()
  await expect(menu.getByText('Off', { exact: true })).toBeVisible()
  await menu.getByRole('checkbox').click()
  await expect(menu).toContainText('2 tools', { timeout: 15_000 })
  await menu.getByRole('button', { name: 'Done', exact: true }).click()
  await say('SLOW')
  await expect(page.locator('.live')).toContainText(/Writing · ≈ \d+ tokens\/s · \d/)
  await shot('live-speed')
  await page.getByRole('button', { name: 'Stop' }).click(); await finished()
  await page.keyboard.press('Control+n')
})

test('offers ready-made tool servers and explains them before they run', async () => {
  const { page } = app
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: 'Tools' }).click()
  const list = page.getByRole('region', { name: 'Ready to use' })
  await expect(list.getByRole('listitem', { name: 'Blender' })).toBeVisible()
  await expect(list.getByRole('listitem', { name: 'ComfyUI' })).toBeVisible()
  await list.getByRole('listitem', { name: 'Microsoft Learn' }).getByRole('checkbox').click()
  const d = page.getByRole('dialog')
  await expect(d).toContainText('goes to https://learn.microsoft.com/api/mcp')
  await d.getByRole('button', { name: 'Cancel' }).click()
  await expect(list.getByRole('listitem', { name: 'Microsoft Learn' }).getByRole('checkbox')).not.toBeChecked()
  const files = list.getByRole('listitem', { name: 'Files', exact: true }).getByRole('checkbox')
  if (await files.isEnabled()) {
    await files.click()
    await d.getByLabel('Folder it may use').fill('C:\\no such folder')
    await d.getByRole('button', { name: 'Turn on' }).click()
    await expect(d.getByRole('alert')).toContainText('choose a folder that exists')
    await d.getByRole('button', { name: 'Cancel' }).click()
  }
  await shot('presets')
})

test('models can be hidden from the lists and shown again', async () => {
  const { page } = app
  await page.getByRole('tab', { name: 'Connections' }).click()
  const card = page.getByRole('region', { name: 'My device' })
  await card.getByRole('button', { name: 'Details for small-model' }).click()
  await page.getByLabel('Name in Zorqel').fill('Gemma4')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await expect(card.getByRole('cell', { name: 'Gemma4 small-model.gguf' })).toBeVisible()
  await card.getByRole('button', { name: 'Details for text-only' }).click()
  await page.getByLabel('In the model lists').selectOption('no')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await expect(card).toContainText('1 of 2 models are shown')
  await expect(card.getByRole('button', { name: 'Details for text-only' })).toHaveCount(0)
  await card.getByRole('button', { name: 'Show all 2' }).click()
  await expect(card).toContainText('hidden by you')
  await card.getByRole('button', { name: 'Details for text-only' }).click()
  await page.getByLabel('In the model lists').selectOption('auto')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await expect(card).not.toContainText('models are shown')
  await page.getByRole('button', { name: 'Back to chat' }).click()
})

test('organises chats', async () => {
  const { page } = app
  const item = page.locator('.menu-wrap', { hasText: 'Hello Zorqel' }).first()
  const option = async (name: string) => { await item.hover(); await item.locator('.dots').click(); await page.locator('.menu').getByRole('button', { name, exact: true }).click() }
  await option('Pin')
  await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible()
  await option('Rename')
  await page.getByRole('dialog').getByLabel('Name').fill('Hello Zorqel renamed'); await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'New project' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Garden'); await page.getByLabel(/^Instructions/).fill('Be brief.')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.locator('summary', { hasText: 'Garden' }).click()
  await page.getByRole('button', { name: 'New chat here' }).click()
  await expect(page.locator('.chat .top')).toContainText('New chatGarden')
  await say('In the project'); await expect(replies().last()).toContainText('Reply to: In the project'); await finished()
  expect(fake.seen.findLast((s) => s.body)!.body.messages[0].content).toBe('Be brief.')
  await page.keyboard.press('Control+k')
  // The app moves the cursor a moment later. Without this, fast typing can land in the message.
  await expect(page.getByRole('searchbox', { name: 'Search chats' })).toBeFocused()
  await page.keyboard.type('hello zorq')
  await expect(page.getByRole('heading', { name: 'Results' })).toBeVisible()
  await expect(page.locator('.lists .chat-item')).toHaveCount(1)
  await page.keyboard.press('Escape')
})

test('themes are readable', async () => {
  const { page } = app
  for (const theme of ['light', 'dark'] as const) {
    await page.keyboard.press('Control+,')
    await page.getByRole('tab', { name: 'General' }).click()
    await page.getByLabel('Theme').selectOption(theme)
    await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark')
    const worst = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('i'))
      const canvas = document.createElement('canvas').getContext('2d')!
      const light = (name: string) => {
        probe.style.color = `var(${name})`
        canvas.fillStyle = getComputedStyle(probe).color; canvas.fillRect(0, 0, 1, 1)
        const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
      }
      const ratio = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05) }
      const pairs = ['--bg', '--surface', '--sunk'].flatMap((bg) => ['--ink', '--soft', '--accent', '--bad'].map((fg) => [fg, bg])).concat([['--on-accent', '--accent'], ['--bad', '--bad-bg'], ['--warn', '--warn-bg'], ['--accent', '--tint']])
      const result = pairs.map(([a, b]) => [ratio(a!, b!), `${a} on ${b}`] as const).sort((a, b) => a[0] - b[0])[0]
      probe.remove()
      return result
    })
    expect(worst![0], worst![1]).toBeGreaterThanOrEqual(4.5)
    await page.getByRole('button', { name: 'Back to chat' }).click()
    await page.locator('.chat-item', { hasText: 'renamed' }).click()
    await expect(replies().first()).toBeVisible()
    await page.locator('.scroll').evaluate((e) => { e.scrollTop = 0 })
    await shot(`chat-${theme}`)
  }
  expect(app.errors).toEqual([])
})
