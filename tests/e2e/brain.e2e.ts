import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { script, startFake, type Fake, type Play } from '../fake-server'
import { actions, launch, newDataDir, type Running } from './launch'
import { copySample } from '../sample'

test.describe.configure({ mode: 'serial' })
const dir = newDataDir(), root = mkdtempSync(path.join(tmpdir(), 'zorqel-e2e-code-')), sample = path.join(root, 'sample')
let fake: Fake, app: Running
const { addConnection, shot } = actions(() => app, () => fake.url)
const file = () => readFileSync(path.join(sample, 'src/cart.js'), 'utf8')
const status = (text: string) => expect(app.page.getByRole('status').first()).toHaveText(text, { timeout: 20_000 })
const approval = () => app.page.getByRole('region', { name: 'Approval' })
const shell = (command: string): Play => ({ tool: 'shell', args: { command, description: 'd' } })
const ask = async (...steps: Play[]) => { await app.page.getByLabel('Task', { exact: true }).fill(script(...steps)); await app.page.keyboard.press('Enter') }
async function addProject(folder: string, localOnly = false) {
  await app.page.getByRole('button', { name: 'Add a project folder' }).click()
  const d = app.page.getByRole('dialog')
  await d.getByLabel('Folder').fill(folder)
  if (localOnly) await d.getByLabel(/^Local only/).check()
  await d.getByRole('button', { name: 'Add folder' }).click()
}

test.beforeAll(async () => {
  copySample(sample)
  fake = await startFake(); app = await launch(dir)
  await app.page.getByRole('button', { name: 'Open settings' }).click()
  await addConnection('My device')
  await app.page.getByRole('button', { name: 'Brain' }).click()
})
test.afterAll(async () => { await app?.close(); await fake?.close() })

test('fixes the failing test with approvals, shows the changes, and undoes them exactly', async () => {
  const { page } = app, before = file()
  await addProject('C:\\Windows')
  await expect(page.getByRole('alert')).toContainText('Choose a project folder')
  await page.getByRole('dialog').getByLabel('Folder').fill(sample)
  await page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await shot('brain-new')
  await ask({ tool: 'update_plan', args: { steps: [{ text: 'Run the tests', status: 'done' }, { text: 'Fix the loop', status: 'doing' }, { text: 'Run the tests again', status: 'todo' }] } }, shell('node --test'), { tool: 'read', args: { path: 'src/cart.js' } },
    { tool: 'edit', args: { path: 'src/cart.js', oldString: 'let i = 1', newString: 'let i = 0' } }, { tool: 'edit', args: { path: 'src/cart.js', oldString: 'sum >= 100', newString: 'sum > 100' } }, shell('node --test'), { text: 'Fixed **both** bugs.' })
  await expect(approval()).toContainText('node --test', { timeout: 20_000 })
  await expect(page.getByRole('img', { name: 'needs your approval' })).toBeVisible()
  await approval().getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(approval()).toContainText('+  for (let i = 0;')
  await expect(page.locator('.tool', { hasText: 'node --test' })).toContainText('exit code 1')
  expect(file(), 'nothing changes before approval').toBe(before)
  await shot('brain-approval')
  await approval().getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(approval()).toContainText('+  return sum > 100')
  await approval().getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(approval()).toContainText('Run this command?')
  await approval().getByRole('button', { name: 'Allow', exact: true }).click()
  await status('Finished')
  await expect(page.locator('.plan li')).toHaveCount(3)
  await expect(page.locator('.tool', { hasText: 'node --test' }).last()).not.toContainText('exit code')
  await expect(page.locator('.changes li')).toHaveText(/src\/cart\.js.*changed \+2 −2/)
  await page.locator('.changes button').first().click()
  await expect(page.getByRole('dialog').locator('.diff .add')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await shot('brain-done')
  await page.getByRole('button', { name: 'Undo all' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Changes undone')
  expect(file()).toBe(before)
})

test('keeps the user\'s own edit and asks before undoing it too', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  await ask({ tool: 'write', args: { path: 'notes.txt', content: 'agent\n' } })
  await approval().getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 })
  await status('Finished')
  writeFileSync(path.join(sample, 'notes.txt'), 'mine\n')
  await page.getByRole('button', { name: 'Undo all' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Some files were not undone' })).toContainText('notes.txt')
  expect(readFileSync(path.join(sample, 'notes.txt'), 'utf8')).toBe('mine\n')
  await page.getByRole('button', { name: 'Undo these too' }).click()
  await expect(page.locator('.status')).toContainText('Changes undone')
  expect(existsSync(path.join(sample, 'notes.txt'))).toBe(false)
})

test('project settings control what runs without asking', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Project settings' }).click()
  const d = page.getByRole('dialog')
  await d.getByLabel('Change files').selectOption('always')
  await d.getByLabel('Command to add').fill('node --test')
  await d.getByRole('button', { name: 'Add', exact: true }).click()
  await shot('brain-settings')
  await d.getByRole('button', { name: 'Save' }).click()
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  await ask(shell('node --test'), shell('rm README.md; type .env'), { text: 'Shall I go on without that?' })
  await expect(approval()).toContainText('It may read passwords or keys', { timeout: 20_000 })
  await expect(approval().getByRole('button', { name: /Always allow/ })).toHaveCount(0)
  await approval().getByLabel('Reason if you deny').fill('Keep the readme')
  await approval().getByRole('button', { name: 'Deny' }).click()
  await status('Finished')
  expect(existsSync(path.join(sample, 'README.md'))).toBe(true)
  expect(JSON.stringify(fake.seen.findLast((s) => s.body)!.body.messages)).toContain('Keep the readme')
})

test('asks before code goes to a cloud provider, and local only blocks it', async () => {
  const { page } = app
  const id = await page.evaluate(async () => {
    const call = async (c: string, p: unknown) => { const r = await (window as any).zorqel.invoke(c, p); if (!r.ok) throw new Error(r.error); return r.value }
    const c = await call('connections.save', { name: 'Cloud', type: 'custom', baseUrl: 'https://cloud.example.com/v1' })
    return (await call('models.add', { connectionId: c.id, modelId: 'big' })).id
  })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.reload()
  await page.getByRole('button', { name: 'Brain' }).click()
  await page.getByLabel('Main model').selectOption(id)
  await ask({ text: 'x' })
  await expect(page.getByRole('dialog', { name: 'Send code to Cloud?' })).toContainText('cloud.example.com')
  await shot('brain-consent')
  await page.getByRole('button', { name: 'Cancel' }).click()
  mkdirSync(path.join(root, 'private'))
  await addProject(path.join(root, 'private'), true)
  await expect(page.getByRole('heading', { name: 'What should be done in private?' })).toBeVisible()
  await page.getByLabel('Main model').selectOption(id)
  await expect(page.getByRole('alert')).toContainText('local only')
  await expect(page.getByRole('button', { name: 'Start' })).toBeDisabled()
})

test('a crash ends the running command, and the changes can still be undone', async () => {
  const { page } = app
  const project = page.locator('details').filter({ has: page.locator('summary', { hasText: 'sample' }) })
  await project.locator('summary').click()
  await project.getByRole('button', { name: 'New task here' }).click()
  await expect(page.getByRole('heading', { name: 'What should be done in sample?' })).toBeVisible()
  await page.getByLabel('Main model').selectOption({ label: 'small-model' })
  await ask({ tool: 'write', args: { path: 'made.txt', content: 'x' } }, shell('echo started > started.txt; sleep 47; echo late > late.txt'))
  await approval().getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 })
  await expect.poll(() => existsSync(path.join(sample, 'started.txt')), { timeout: 10_000 }).toBe(true)
  const names = (filter: string) => execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and (${filter}) } | ForEach-Object { "$($_.ProcessId)" }) -join ','`], { encoding: 'utf8' }).trim()
  // Follows the engine of this test only. The user may have Zorqel open as well.
  const engine = names(`$_.Name -eq 'opencode.exe' -and $_.ParentProcessId -eq ${app.child.pid}`)
  expect(engine).toMatch(/^\d+$/)
  const running = `$_.ProcessId -eq ${engine} -or $_.ParentProcessId -eq ${engine} -or $_.CommandLine -like '*sleep 47*' -or $_.ExecutablePath -like '*${path.basename(dir)}*'`
  expect(names(running).split(',').length, 'the check sees the engine and its command').toBeGreaterThan(1)
  await app.kill()
  const left = () => names(running)
  await expect.poll(left, { timeout: 15_000 }).toBe('')
  app = await launch(dir)
  await app.page.getByRole('button', { name: 'Brain' }).click()
  await app.page.locator('.chat-item', { hasText: 'Stopped' }).first().click()
  await expect(app.page.getByText('Zorqel closed while this task was running.')).toBeVisible()
  await app.page.getByRole('button', { name: 'Undo all' }).click()
  await app.page.getByRole('dialog').getByRole('button', { name: 'Undo', exact: true }).click()
  // Nobody can tell who made the changes of an interrupted command, so Zorqel asks.
  await app.page.getByRole('button', { name: 'Undo these too' }).click()
  await expect(app.page.locator('.status')).toContainText('Changes undone')
  for (const f of ['made.txt', 'started.txt', 'late.txt']) expect(existsSync(path.join(sample, f)), f).toBe(false)
  expect(app.errors).toEqual([])
})
