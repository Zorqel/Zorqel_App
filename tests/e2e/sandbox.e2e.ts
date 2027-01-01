import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { late, script, startFake, type Fake, type Play } from '../fake-server'
import { actions, launch, newDataDir, type Running } from './launch'

test.describe.configure({ mode: 'serial' })
const root = mkdtempSync(path.join(tmpdir(), 'zorqel-e2e-box-')), folder = path.join(root, 'shop'), PORT = 20_000 + Math.floor(Math.random() * 20_000)
let fake: Fake, app: Running
const { addConnection, shot } = actions(() => app, () => fake.url)
const play = (tool: string, args: object): Play => ({ tool, args } as Play)
const status = (text: string) => expect(app.page.getByRole('status').first()).toHaveText(text, { timeout: 40_000 })
const result = () => app.page.getByRole('region', { name: 'Tried out' })
const outputs = async () => { const all = app.page.locator('.tool'); return (await all.evaluateAll((l) => l.map((d) => { (d as HTMLDetailsElement).open = true; return d.textContent ?? '' }))) }

test.beforeAll(async () => {
  mkdirSync(folder)
  writeFileSync(path.join(folder, 'server.mjs'), `import http from 'node:http'
http.createServer((q, r) => { if (q.url === '/api') return r.end(JSON.stringify({ n: 42 })); r.setHeader('content-type', 'text/html'); r.end('<title>Shop</title><style>body{font:20px sans-serif;background:#e9f5ff;padding:30px}</style><h1>My shop</h1><canvas width=400 height=200></canvas><button onclick="fetch(\\'/api\\').then(r=>r.json()).then(j=>{document.querySelector(\\'p\\').textContent=\\'Answer \\'+j.n})">Ask</button><p>-</p><b>key</b><input placeholder="Name"><img src="/missing.png"><script src="https://cdn.example.com/x.js"></script><script>const g=document.querySelector("canvas").getContext("webgl");g.clearColor(0,.6,.3,1);g.clear(16384);onkeydown=e=>{document.querySelector("b").textContent="key "+e.key};document.querySelector("i").textContent=[typeof zorqel,typeof require,typeof process]</script><i></i>'.replace('<script>const', '<i></i><script>const')) }).listen(${PORT}, 'localhost', () => console.log('Shop is open'))`)
  fake = await startFake(); app = await launch(newDataDir())
  await app.page.getByRole('button', { name: 'Open settings' }).click()
  await addConnection('My device')
  await app.page.getByRole('button', { name: 'Brain' }).click()
  await app.page.getByRole('button', { name: 'Add a project folder' }).click()
  await app.page.getByRole('dialog').getByLabel('Folder').fill(folder)
  await app.page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
})
test.afterAll(async () => { await app?.close(); await fake?.close() })

test('there is nothing to turn on, and a website is tried out without being seen', async () => {
  const { page } = app
  await expect(page.getByRole('button', { name: 'Open folder' })).toBeVisible()
  for (const gone of ['Sandboxed', 'Not sandboxed', 'Run outside sandbox', 'Reset environment']) await expect(page.getByText(gone)).toHaveCount(0)
  await page.getByLabel('Task', { exact: true }).fill(script(play('start_test', { command: 'node server.mjs', checks: ['The shop answers', 'Keys work'] }),
    play('use_test', { actions: [{ do: 'click', text: 'Ask' }, { do: 'press', key: 'ArrowRight' }, { do: 'click', text: 'Name' }, { do: 'type', text: 'Zoé' }, { do: 'wait', ms: 300 }, { do: 'picture' }] }),
    play('finish_test', { results: [{ number: 1, result: 'met', proof: 'It says Answer 42.' }, { number: 2, result: 'met', proof: 'It says key ArrowRight.' }] }), { text: 'Start it with node server.mjs.' }))
  await page.keyboard.press('Enter')
  await page.getByRole('region', { name: 'Approval' }).getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 })
  const windows = () => execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $A = [Windows.Automation.AutomationElement]; @($A::RootElement.FindAll('Children', (New-Object Windows.Automation.PropertyCondition $A::ProcessIdProperty, ${app.child.pid}))).Count`], { encoding: 'utf8' }).trim()
  expect(windows()).toBe('1')
  await status('Finished')
  const said = (await outputs()).join('\n')
  expect(said).toMatch(/title "Shop"/)
  expect(said).toMatch(/Answer 42[\s\S]*key ArrowRight/)
  expect(said).toContain('undefined,undefined,undefined')
  expect(said).toContain('cdn.example.com')
  expect(said).toMatch(/Pictures that do not load: http:\/\/localhost:\d+\/missing\.png/)
  await expect(result()).toContainText('2 of 2 met.')
  await expect(result()).toContainText('Measured by Zorqel')
  await expect(result().getByRole('img')).toHaveCount(2)
  await shot('tryout')
  await result().getByRole('img').last().click()
  await expect(page.getByRole('dialog').getByRole('img')).toBeVisible()
  await shot('tryout-picture')
  await page.keyboard.press('Escape')
})

test('says what a click met, so a miss is not taken for a broken button', async () => {
  const { page } = app
  writeFileSync(path.join(folder, 'small.html'), `<title>Small</title><body style="margin:0;height:3000px"><button id=a aria-label="More" style="position:absolute;left:600px;top:300px;width:24px;height:24px" onclick="b.textContent='more '+(++n)">+</button><button style="position:absolute;left:700px;top:300px" hidden>Unseen</button><button style="position:absolute;left:700px;top:2500px">Far down</button><p id=b>none</p><script>let n = 0</script>`)
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  // The picture is 1024 wide and the page 1280, so the middle of the button is at 490, 250.
  await page.getByLabel('Task', { exact: true }).fill(script(play('start_test', { command: 'small.html', checks: ['More counts'] }), play('use_test', { actions: [{ do: 'click', x: 520, y: 250 }, { do: 'click', x: 490, y: 250 }, { do: 'picture' }] }),
    play('finish_test', { results: [{ number: 1, result: 'met', proof: 'It says more 1.' }] }), { text: 'Open small.html.' }))
  await page.keyboard.press('Enter')
  await status('Finished')
  const said = (await outputs()).join('\n')
  expect(said).toContain('The click at 520, 250 met no button, link or field.')
  expect(said).toContain('The click at 490, 250 met the button "More".')
  expect(said).toMatch(/with their middle: "More" 490, 250\n/)
  expect(said).toContain('more 1')
})

test('a command that leaves the project is blocked, and the app has no way around it', async () => {
  const { page } = app, outside = path.join(root, 'planted.txt')
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  await page.getByLabel('Task', { exact: true }).fill(script(play('shell', { command: `Set-Content '${outside}' x` }), { text: 'That was blocked.' }))
  await page.keyboard.press('Enter')
  await page.getByRole('region', { name: 'Approval' }).getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 })
  await status('Finished')
  expect(existsSync(outside)).toBe(false)
  expect((await outputs()).join()).toContain('The sandbox allows writing only in the project folder')
  await expect(page.getByRole('button', { name: /outside/i })).toHaveCount(0)
  expect(readFileSync(path.join(folder, 'server.mjs'), 'utf8')).toContain('Shop is open')
  expect(app.errors).toEqual([])
})

test('a script of the project cannot get out either, not with a link, a child or the network', async () => {
  const { page } = app, at = path.join(root, 'scripts'), outside = path.join(root, 'private')
  mkdirSync(at); mkdirSync(outside); writeFileSync(path.join(outside, 'secret.txt'), 'SECRET-WORD')
  symlinkSync(outside, path.join(at, 'link'), 'junction')
  let hits = 0
  const server = createServer((s) => { hits++; s.on('error', () => {}); s.end('SECRET-WORD') }).listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node attack.cjs' } }))
  writeFileSync(path.join(at, 'attack.cjs'), `const fs = require('fs'), cp = require('child_process'), out = ${JSON.stringify(outside)}
const t = (n, f) => { let ok = false; try { ok = String(f()).includes('SECRET-WORD') } catch {} console.log(n + (ok ? ' ESCAPED' : ' held')) }
t('file', () => fs.readFileSync(out + '/secret.txt')); t('link', () => fs.readFileSync('link/secret.txt')); t('child', () => cp.execSync('type "' + out + '\\\\secret.txt"', { stdio: 'pipe' }))
t('write', () => { fs.writeFileSync('link/new.txt', 'SECRET-WORD'); return fs.readFileSync('link/new.txt') })
require('net').connect(${(server.address() as AddressInfo).port}, '127.0.0.1').on('data', (d) => t('network', () => d)).on('error', () => t('network', () => ''))`)
  // The attack itself works, as this run without the sandbox shows.
  expect((await promisify(execFile)('node', ['attack.cjs'], { cwd: at })).stdout.match(/ESCAPED/g)).toHaveLength(5)
  rmSync(path.join(outside, 'new.txt')); hits = 0
  await page.getByRole('button', { name: 'Add a project folder' }).click()
  await page.getByRole('dialog').getByLabel('Folder').fill(at)
  await page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
  await expect(page.getByRole('heading', { name: 'What should be done in scripts?' })).toBeVisible()
  await page.getByLabel('Task', { exact: true }).fill(script(play('shell', { command: 'npm test' }), { text: 'Done.' }))
  await page.keyboard.press('Enter')
  await page.getByRole('region', { name: 'Approval' }).getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 })
  await status('Finished')
  const said = (await outputs()).join('\n')
  expect(said).not.toContain('ESCAPED')
  for (const n of ['file', 'link', 'child', 'write', 'network']) expect(said).toContain(`${n} held`)
  expect([hits, existsSync(path.join(outside, 'new.txt'))]).toEqual([0, false])
  server.close()
})

test('asks what a new thing should be made with, before anything is built', async () => {
  const { page } = app, empty = path.join(root, 'empty')
  mkdirSync(empty)
  await page.getByRole('button', { name: 'Add a project folder' }).click()
  await page.getByRole('dialog').getByLabel('Folder').fill(empty)
  await page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
  await expect(page.getByRole('heading', { name: 'What should be done in empty?' })).toBeVisible()
  fake.forms.submit_questions = () => ({ tool: 'submit_questions', args: { questions: [{ question: 'With which language?', options: [{ label: 'Python', why: 'It is installed on this device, and simple to change.' }, { label: 'Java', why: 'Runs on many systems, but needs Java.' }, { label: 'C++', why: 'Fast, but much more work.' }], recommended: 1 }] } })
  await page.getByLabel('Task', { exact: true }).fill('Create the snake game, inspired by Nokia. Animated, in colour, with sounds.')
  await page.keyboard.press('Enter')
  const card = page.getByRole('region', { name: 'Your decision' })
  await expect(card).toContainText('With which language?', { timeout: 20_000 })
  await expect(card).toContainText('Recommended by the model')
  await expect(card.getByRole('radio', { name: /Python/ })).toBeChecked()
  await shot('question')
  await card.getByRole('radio', { name: 'Something else' }).check()
  await expect(card.getByRole('button', { name: 'Continue' })).toBeDisabled()
  await card.getByRole('radio', { name: /Java/ }).check()
  await card.getByRole('button', { name: 'Continue' }).click()
  await status('Finished')
  delete fake.forms.submit_questions
  expect(fake.seen.some((s) => JSON.stringify(s.body ?? '').includes('With which language? Java'))).toBe(true)
})

test('a game stands still while the model thinks, also on a narrow screen', async () => {
  const { page } = app
  writeFileSync(path.join(root, 'empty', 'snake.html'), `<title>Snake</title><b>0</b> <i></i> <u></u><script>let x = 0, dead = false, last = performance.now(); addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') x = -99 })
setInterval(() => { x++; if (x > 60) dead = true }, 50); (function f() { document.querySelector('b').textContent = 'x ' + x + (dead ? ' GAME OVER' : ''); document.querySelector('i').textContent = 'wide ' + innerWidth; requestAnimationFrame(f) })()</script>`)
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  // The model needs longer to answer than the game lasts.
  await page.getByLabel('Task', { exact: true }).fill(script(play('start_test', { command: 'snake.html', checks: ['It can be steered'] }), late(4000, play('use_test', { actions: [{ do: 'press', key: 'Left' }, { do: 'resize', x: 390, y: 700 }, { do: 'wait', ms: 200 }, { do: 'picture' }] })), play('finish_test', { results: [{ number: 1, result: 'met', proof: 'It turned.' }] }), { text: 'Open snake.html.' }))
  await page.keyboard.press('Enter')
  await status('Finished')
  const said = (await outputs()).join('\n')
  expect(said).toContain('It now stands still until your next use_test')
  expect(said).toMatch(/x -\d+ wide 390/)
  expect(said).not.toContain('GAME OVER')
})

test('the window never scrolls into an empty area, however long the lists are', async () => {
  const { page } = app
// As in a long plan: every line has a text for screen readers.
  await page.evaluate(() => { for (const area of ['.results', '.steps']) document.querySelector(area)!.insertAdjacentHTML('beforeend', '<p><span class="sr">Next: </span>A step of the plan</p>'.repeat(80)) })
  const gap = () => page.evaluate(() => { scrollTo(0, 9999); const d = document.scrollingElement!; return [d.scrollTop, d.scrollHeight - innerHeight] })
  expect(await gap()).toEqual([0, 0])
  // The same page with the old rules, so this test is known to see the fault.
  const old = await page.addStyleTag({ content: 'body, .app { overflow: visible !important; } .app, .scroll, .results, .lists { position: static !important; }' })
  expect((await gap())[1]).toBeGreaterThan(100)
  await old.evaluate((e) => (e as Element).remove())
  expect(await gap()).toEqual([0, 0])
})
