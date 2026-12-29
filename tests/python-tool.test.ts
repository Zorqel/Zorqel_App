import { spawnSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { makeApp, type TestApp } from './setup'

// Needs uv, and downloads the sandbox (19 MB) the first time.
const uv = spawnSync('uv', ['--version'], { shell: false }).status === 0
describe.skipIf(!uv)('the Python tool', () => {
  let app: TestApp
  beforeAll(async () => { app = makeApp(); await app.mcp.usePreset({ presetId: 'python', enabled: true }); expect((await app.mcp.list())[0]).toMatchObject({ state: 'ready', tools: [{ name: 'run_python' }] }) }, 120_000)
  afterAll(() => app.close())
  const run = (code: string) => app.mcp.call(app.mcp.tools()[0]!, { code }, AbortSignal.timeout(30_000))

  it('calculates, prints and explains errors', async () => {
    expect(await run('print(sum(range(101)))\n2 ** 10')).toEqual({ text: '5050\n1024\n', failed: false })
    expect(await run('print("héllo ✓")\n1 / 0')).toMatchObject({ failed: true, text: expect.stringMatching(/héllo ✓[\s\S]*ZeroDivisionError/) })
  })
  it('has no files, network, environment or other programs', async () => {
    for (const code of ['open("C:/Windows/win.ini").read()', 'open("x.txt", "w").write("x")', 'import os\nos.environ["PATH"]', 'import os\nos.system("calc")', 'import subprocess', 'import socket', 'import urllib.request', 'import ctypes'])
      expect((await run(code)).failed, code).toBe(true)
  })
  it('stops endless programs, and works again after that', async () => {
    expect(await run('x = [0]\nwhile True: x = x + x')).toMatchObject({ failed: true, text: expect.stringContaining('MemoryError') })
    expect(await run('while True: pass')).toMatchObject({ failed: true, text: expect.stringContaining('TimeoutError') })
    expect(await run('6 * 7')).toEqual({ text: '42\n', failed: false })
  }, 30_000)
})
