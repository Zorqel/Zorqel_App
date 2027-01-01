import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, expect, type Browser, type Page } from '@playwright/test'

/** Set ZORQEL_EXE to test an installed copy instead of the development build. */
const exe = process.env.ZORQEL_EXE ?? path.resolve('node_modules/electron/dist/electron.exe')
export const newDataDir = () => mkdtempSync(path.join(tmpdir(), 'zorqel-e2e-'))

export interface Running { page: Page; browser: Browser; child: ChildProcess; errors: string[]; close(): Promise<void>; kill(): Promise<void> }

/** `fresh`: as after the installation. Otherwise the notice about the sandbox was already read. */
export async function launch(dataDir: string, fresh = false): Promise<Running> {
  const args = [...(process.env.ZORQEL_EXE ? [] : ['.']), `--user-data-dir=${dataDir}`, '--remote-debugging-port=0', '--no-update-check', ...(process.env.ZORQEL_TEST_ARGS?.split('|') ?? [])]
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const url = await new Promise<string>((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error(`The app did not start: ${out}`)), 30_000)
    child.stderr!.on('data', (d) => { out += d; const m = /DevTools listening on (ws:\S+)/.exec(out); if (m) { clearTimeout(timer); resolve(m[1]!) } })
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`The app closed (${code}): ${out}`)) })
  })
  const browser = await chromium.connectOverCDP(url)
  const context = browser.contexts()[0]!
  const page = context.pages()[0] ?? (await context.waitForEvent('page'))
  page.setDefaultTimeout(6_000)
  await page.emulateMedia({ colorScheme: null }) // Playwright forces light mode unless told not to.
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.getByRole('navigation', { name: 'Chats' }).waitFor()
  if (!fresh) await page.evaluate(() => (window as any).zorqel.invoke('setup.accept'))
  const gone = () => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>((r) => child.once('exit', () => r())))
  return {
    page, browser, child, errors,
    async close() { const done = gone(); await browser.newBrowserCDPSession().then((c) => c.send('Browser.close')).catch(() => { /* It is closed already. */ }); await done },
    async kill() { const done = gone(); child.kill('SIGKILL'); await done }
  }
}

/** Actions shared by the test files. The app is passed as a function because restarts replace it. */
export function actions(app: () => Running, server: () => string) {
  const replies = () => app().page.locator('.entry.assistant')
  return {
    replies,
    shot: (name: string) => app().page.screenshot({ path: `test-results/shots/${name}.png` }),
    finished: () => expect(app().page.locator('.pulse')).toHaveCount(0),
    async addConnection(name: string, key?: string) {
      const { page } = app()
      await page.getByRole('button', { name: 'Add connection' }).click()
      const d = page.getByRole('dialog')
      await d.getByLabel('Name', { exact: true }).fill(name)
      await d.getByLabel('Base URL').fill(`${server()}/v1`)
      if (key) await d.getByLabel(/^API key/).fill(key)
      await d.getByRole('button', { name: 'Save' }).click()
      await expect(d).toHaveCount(0)
    },
    async say(text: string) {
      await app().page.getByLabel('Message', { exact: true }).fill(text)
      await app().page.keyboard.press('Enter')
    }
  }
}
