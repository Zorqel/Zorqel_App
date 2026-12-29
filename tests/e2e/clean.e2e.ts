import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { startFake, type Fake } from '../fake-server'
import { actions, launch, newDataDir, type Running } from './launch'

test.describe.configure({ mode: 'serial' })
const folder = path.join(mkdtempSync(path.join(tmpdir(), 'zorqel-e2e-clean-')), 'game')
let fake: Fake, app: Running
const { addConnection, shot } = actions(() => app, () => fake.url)
const ask = (channel: string, payload?: unknown) => app.page.evaluate(async ([c, p]) => (window as any).zorqel.invoke(c, p), [channel, payload] as const)
test.beforeAll(async () => {
  mkdirSync(path.join(folder, 'dist'), { recursive: true }); writeFileSync(path.join(folder, 'dist', 'Snake.exe'), 'x'); writeFileSync(path.join(folder, 'game.py'), '')
  fake = await startFake(); app = await launch(newDataDir())
  await app.page.getByRole('button', { name: 'Open settings' }).click()
  await addConnection('My PC')
  await app.page.getByRole('button', { name: 'Brain' }).click()
  await app.page.getByRole('button', { name: 'Add a project folder' }).click()
  await app.page.getByRole('dialog').getByLabel('Folder').fill(folder)
  await app.page.getByRole('dialog').getByRole('button', { name: 'Add folder' }).click()
  await expect(app.page.getByRole('heading', { name: 'What should be done in game?' })).toBeVisible()
})
test.afterAll(async () => { await app?.close(); await fake?.close() })

// Nothing here turns on or opens Windows Sandbox. That changes the PC, so only a person may do it.
test('offers the clean test only where Windows has it, and explains what turning it on means', async () => {
  const { page } = app, offered = (await ask('clean.offered')).value as boolean, button = page.getByRole('button', { name: 'Clean test' })
  if (!offered) { await expect(button).toHaveCount(0); return }
  await button.click()
  const d = page.getByRole('dialog', { name: 'Clean test' })
  await expect(d).toContainText('a new, empty Windows')
  const info = (await ask('clean.info', (await ask('brain.projects')).value[0].id)).value
  expect(info).toMatchObject({ offered: true, files: ['dist/Snake.exe'], run: null })
  if (info.on) await expect(d.getByRole('button', { name: 'Start the clean test' })).toBeEnabled()
  else if (!info.lacks) for (const t of ['What changes:', 'Why:', 'Size:', 'Administrator rights:', 'Restart:', 'Zorqel does not restart your PC']) await expect(d).toContainText(t)
  await shot('clean-off')
  await d.getByRole('button', { name: 'Close' }).last().click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('refuses a program outside of the project, and a test without Windows Sandbox', async () => {
  const id = (await ask('brain.projects')).value[0].id
  expect((await ask('clean.start', { projectId: id, file: '../../x.exe', stay: false })).error).toContain('Choose a program')
  if (!(await ask('clean.info', id)).value.on) expect((await ask('clean.start', { projectId: id, file: 'dist/Snake.exe', stay: false })).error).toContain('not turned on')
  expect(app.errors).toEqual([])
})
