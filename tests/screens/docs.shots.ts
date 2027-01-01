import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, newDataDir } from '../e2e/launch'
import { copySample } from '../sample'
import { CARD } from '../strata-kit'

// Every reply here is written by hand. The pictures show how the app looks, not what a model can do.
// Replies arrive in one piece, so Zorqel shows no speed. An invented one would be misleading.
type Reply = { text: string } | { tool: string; args: object; think?: string }
const tool = (name: string, args: object, think?: string): Reply => ({ tool: name, args, ...(think ? { think } : {}) })
const TASK: Reply[] = [
  tool('update_plan', { steps: [{ text: 'Run the tests', status: 'doing' }, { text: 'Find the cause', status: 'todo' }, { text: 'Fix it and test again', status: 'todo' }] }, 'I will start with the tests.'),
  tool('shell', { command: 'node --test', description: 'Run the tests' }),
  tool('read', { path: 'src/cart.js' }),
  tool('edit', { path: 'src/cart.js', oldString: 'let i = 1', newString: 'let i = 0' }, 'The loop starts at 1, so it skips the first item.'),
  tool('edit', { path: 'src/cart.js', oldString: 'sum >= 100', newString: 'sum > 100' }, 'The discount limit is wrong too. The comment says over 100.'),
  tool('shell', { command: 'node --test', description: 'Run the tests again' }),
  tool('update_plan', { steps: [{ text: 'Run the tests', status: 'done' }, { text: 'Find the cause', status: 'done' }, { text: 'Fix it and test again', status: 'done' }] }),
  { text: 'I fixed two mistakes in `src/cart.js`:\n\n1. The loop skipped the first item.\n2. The discount started at exactly 100 instead of above 100.\n\nI ran `node --test`, and all 4 tests pass.' }
]
const CSS = 'body{font:17px/1.6 Segoe UI,sans-serif;margin:0;background:#f3f6f4;color:#1c2b26}header{background:#0f5e4b;color:#fff;padding:44px 7%}h1{margin:0;font-size:40px}main{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;padding:34px 7%}article{background:#fff;border-radius:10px;padding:22px;box-shadow:0 1px 5px #0002}button{background:#0f5e4b;color:#fff;border:0;border-radius:6px;padding:10px 18px;font:inherit}aside{margin:0 7%;padding:18px 22px;background:#fff;border-radius:10px}@media(max-width:700px){main{grid-template-columns:1fr}}'
const PAGE = `<!doctype html><title>Rainy Day Bikes</title><meta name="viewport" content="width=device-width"><style>${CSS}</style><header><h1>Rainy Day Bikes</h1>City bikes for every weather. Rent one for a day.</header><main>${[['Swift', 14], ['Harbour', 18], ['Cargo', 26]].map(([n, p]) => `<article><h2>${n}</h2><p>${p} € a day</p><button onclick="add('${n}',${p})">Rent ${n}</button></article>`).join('')}</main><aside id="o">Nothing chosen yet.</aside><script>let sum=0,l=[];function add(n,p){sum+=p;l.push(n);o.innerHTML='<b>Your bikes:</b> '+l.join(', ')+'. <b>Total: '+sum+' €</b>'}</script>`
const SHOP: Reply[] = [
  tool('write', { path: 'index.html', content: PAGE }),
  tool('start_test', { command: 'index.html', checks: ['Three bikes with a price', 'A click adds a bike and the total', 'Readable on a phone'] }),
  tool('use_test', { actions: [{ do: 'click', text: 'Rent Harbour' }, { do: 'click', text: 'Rent Cargo' }, { do: 'picture' }] }),
  tool('use_test', { actions: [{ do: 'resize', width: 390, height: 800 }, { do: 'picture' }] }),
  tool('finish_test', { results: [{ number: 1, result: 'met', proof: 'Swift, Harbour and Cargo, each with a price.' }, { number: 2, result: 'met', proof: 'Harbour and Cargo are listed, total 44 €.' }, { number: 3, result: 'met', proof: 'One column at 390 pixels.' }] }),
  tool('shell', { command: 'node --test', description: 'Run the tests of the project' }),
  { text: 'The page is ready. Open `index.html` in the project folder.\n\nIt shows three bikes with their price. A click adds a bike and counts the total.' }
]
const CHAT = 'You only need the standard library:\n\n```python\nimport csv\n\nwith open("sales.csv", newline="") as file:\n    total = sum(float(row["amount"]) for row in csv.DictReader(file))\n\nprint(f"Total: {total:.2f}")\n```\n\n`DictReader` uses the first line as column names. For other files, change two things:\n\n| Part | Meaning |\n|---|---|\n| `"sales.csv"` | The file to read |\n| `"amount"` | The column to add up |\n\nIf a cell can be empty, use `float(row["amount"] or 0)`.'

function reply(body: any): Reply {
  const said = JSON.stringify(body.messages), names = (body.tools ?? []).map((t: any) => t.function.name)
  if (said.includes('Rainy Day Bikes') && names.includes('shell')) return SHOP[body.messages.slice(body.messages.findLastIndex((m: any) => m.role === 'user' && String(m.content).includes('Rainy'))).filter((m: any) => m.role === 'assistant').length] ?? { text: 'Done.' }
  if (said.includes('You write one short note')) return { text: JSON.stringify({ category: 'logic', situation: 'Cart totals in src/cart.js are too low or the discount is wrong.', wrong: 'The loop started at index 1 and skipped the first item. The discount used >= instead of >.', worked: 'Start the loop at 0 and give the discount only above 100.' }) }
  if (names.includes('shell')) return TASK[body.messages.slice(body.messages.findLastIndex((m: any) => m.role === 'user')).filter((m: any) => m.role === 'assistant').length] ?? { text: 'Done.' }
  return { text: CHAT }
}

test('pictures for the documentation', async () => {
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => { raw += d })
    req.on('end', () => void (async () => {
      if (req.url!.endsWith('/models')) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: ['local-model', 'review-model'].map((id) => ({ id, context_length: 32768, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, supported_parameters: ['tools', 'reasoning'] })) }))
      if (req.method !== 'POST') return res.writeHead(404).end()
      const body = JSON.parse(raw), r = reply(body), id = Math.random().toString(36).slice(2)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
      if ('text' in r) send({ content: r.text })
      else { if (r.think) send({ content: r.think }); send({ tool_calls: [{ index: 0, id: `call_${id}_long`, type: 'function', function: { name: r.tool, arguments: JSON.stringify(r.args) } }] }) }
      send({}, 'text' in r ? 'stop' : 'tool_calls')
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 2300 + body.messages.length * 210, completion_tokens: Math.ceil(('text' in r ? r.text : (r.think ?? '') + JSON.stringify(r.args)).length / 4) } })}\n\n`)
      res.end('data: [DONE]\n\n')
    })())
  })
  await new Promise<void>((r) => server.listen(8080, '127.0.0.1', r).on('error', () => server.listen(0, '127.0.0.1', r)))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  const folder = path.join(mkdtempSync(path.join(tmpdir(), 'zorqel-docs-')), 'shop')
  copySample(folder)
  const app = await launch(newDataDir()), { page } = app
  const shot = async (name: string) => { await page.mouse.move(2, 2); await page.waitForTimeout(250); await page.screenshot({ path: `docs/images/${name}.png` }) }
  const save = () => page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  try {
    await page.getByRole('button', { name: 'Open settings' }).click()
    await page.getByRole('button', { name: 'Add connection' }).click()
    await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('My device')
    await page.getByRole('dialog').getByLabel('Base URL').fill(url)
    await save()
    for (const [model, name] of [['local-model', 'Local model'], ['review-model', 'Rescue model']]) { await page.getByRole('button', { name: `Details for ${model}` }).click(); await page.getByLabel('Name in Zorqel').fill(name!); await save(); await expect(page.getByRole('dialog')).toHaveCount(0) }
    await shot('connections')
    await page.getByRole('tab', { name: 'Tools' }).click()
    await expect(page.getByRole('listitem', { name: 'Python' })).toBeVisible()
    await shot('tools')
    await page.getByRole('tab', { name: 'Brain' }).click()
    await page.getByLabel(/^Ask me before new work/).uncheck()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()

    await page.keyboard.press('Control+n')
    await page.getByLabel('Model', { exact: true }).selectOption({ label: 'Local model' })
    await page.getByLabel('Message', { exact: true }).fill('How do I add up one column of a CSV file in Python?')
    await page.keyboard.press('Enter')
    await expect(page.locator('.entry.assistant')).toContainText('If a cell can be empty')
    await expect(page.locator('.pulse')).toHaveCount(0)
    await page.locator('.scroll').evaluate((e) => { e.scrollTop = 0 })
    await shot('chat')

    await page.getByRole('button', { name: 'Brain', exact: true }).click()
    await page.getByRole('button', { name: 'Add a project folder' }).click()
    await page.getByRole('dialog').getByLabel('Folder').fill(folder)
    await page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.getByLabel('Main model').selectOption({ label: 'Local model' })
    await page.getByLabel('Task', { exact: true }).fill('The tests fail. Find out why and fix it.')
    await page.keyboard.press('Enter')
    const card = page.getByRole('region', { name: 'Approval' }), finished = page.getByText('all 4 tests pass')
    let taken = false
    while (!(await finished.isVisible())) {
      if (await card.isVisible()) {
        if (!taken && (await card.getByText('let i = 0').isVisible())) { taken = true; await shot('brain-approval') }
        await card.getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 2000 }).catch(() => {})
      }
      await page.waitForTimeout(150)
    }
    await expect(page.getByRole('status').first()).toHaveText('Finished')
    await expect(page.getByText('Verified.')).toBeVisible()
    await page.getByRole('button', { name: 'Notes', exact: true }).click()
    await expect(page.getByRole('dialog')).toContainText('Start the loop at 0')
    await page.getByRole('dialog').locator('summary').click()
    await shot('notes')
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click()
    await page.getByRole('button', { name: 'Accept changes' }).click()
    await page.getByRole('button', { name: 'New task here' }).click()
    await page.getByRole('button', { name: 'Tools', exact: true }).click()
    await page.getByRole('dialog').getByLabel('Permission for Change files').selectOption('here')
    await page.getByRole('dialog').getByLabel('Permission for Run commands').selectOption('here')
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()
    await page.getByLabel('Task', { exact: true }).fill('Make a small page for the bike rental "Rainy Day Bikes" with three bikes, prices and a total.')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('status').first()).toHaveText('Finished', { timeout: 60_000 })
    await expect(page.getByRole('region', { name: 'Tried out' })).toContainText('3 of 3 met.')
    await shot('brain-result')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Set up Local model' }).click()
    await expect(page.getByRole('dialog').getByRole('region', { name: 'Server info' })).toContainText('This server does not offer')
    await page.getByRole('dialog').evaluate((e) => { e.scrollTop = 0 })
    await shot('model-setup')
    expect(app.errors).toEqual([])
  } finally { await app.close(); server.closeAllConnections(); server.close() }
})

// The real list of models, and a graphics card that stands in for the one of this device. Nothing is downloaded.
test('the page for models', async () => {
  const at = path.join(mkdtempSync(path.join(tmpdir(), 'zorqel-docs-')), 'card.json')
  writeFileSync(at, JSON.stringify({ hardware: CARD }))
  process.env.ZORQEL_TEST_STRATA = at
  const app = await launch(newDataDir()), { page } = app
  try {
    await page.getByRole('button', { name: 'Open settings' }).click()
    await page.getByRole('tab', { name: 'Models' }).click()
    await page.getByRole('combobox', { name: 'Version' }).click()
    await expect(page.getByRole('option').first()).toBeVisible()
    await page.mouse.move(2, 2)
    await page.waitForTimeout(250)
    await page.screenshot({ path: 'docs/images/models.png' })
    expect(app.errors).toEqual([])
  } finally { delete process.env.ZORQEL_TEST_STRATA; await app.close() }
})
