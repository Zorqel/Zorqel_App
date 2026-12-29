import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Db } from '../src/main/db'
import type { FetchLike } from '../src/main/providers/common'
import type { Sandbox } from '../src/main/sandbox/sandbox'
import { cleanReport, Setup } from '../src/main/setup/setup'
import { OFFERS, Toolbox, toolsIn } from '../src/main/setup/toolbox'
import { hasWindowsSandbox, judgeWindows, readWindows, type WindowsInfo } from '../src/main/setup/windows'
import type { SandboxStatus } from '../src/shared/types'
import { testBox } from './box'
import { brainKit, say, shell } from './brain-kit'

const root = mkdtempSync(path.join(tmpdir(), 'zorqel-setup-')), pc = (build: number, revision: number, more: Partial<WindowsInfo> = {}): WindowsInfo => ({ build, revision, edition: 'Professional', release: '24H2', arch: 'AMD64', ...more })
let n = 0
/** A sandbox that says what the test wants, and counts how often it was really used. */
function fakeBox(answer: () => SandboxStatus) {
  const box = { status: { state: 'unknown', reason: '' } as SandboxStatus, used: 0, tidied: 0, allowed: (() => null) as () => string | null, check: async () => { const no = box.allowed(); if (no) return (box.status = { state: 'off', reason: no, part: 'notice' }); box.used++; return (box.status = answer()) }, stopAll: async () => {}, tidy: () => { box.tidied++ } }
  return box
}
function make(answer: () => SandboxStatus, windows = pc(26100, 9999), db = new Db(path.join(root, `${n++}.db`)), version = '1') {
  const box = fakeBox(answer), setup = new Setup(db, box as unknown as Sandbox, new Toolbox(path.join(root, `t${n}`), fetch, OFFERS, () => ''), version, async () => windows, async () => false)
  return { box, setup, db }
}
const OK: SandboxStatus = { state: 'ready', reason: '' }, item = (s: Awaited<ReturnType<Setup['state']>>, id: string) => s.items.find((i) => i.id === id)!
afterAll(() => { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

describe('the first start', () => {
  it('the sandbox never runs before the notice was read, and the notice comes only once', async () => {
    const { box, setup, db } = make(() => OK)
    await setup.begin()
    await setup.check()
    expect([box.used, (await setup.state()).notice, (await setup.state()).ready]).toEqual([0, true, false])
    const s = await setup.accept()
    expect([box.used, s.notice, s.ready, s.items.filter((i) => i.state === 'action')]).toEqual([1, false, true, []])
    const later = make(() => OK, pc(26100, 9999), db)
    await later.setup.begin()
    expect([(await later.setup.state()).notice, later.box.used], 'tested again at each start').toEqual([false, 1])
  })

  it('the real sandbox keeps to that too', async () => {
    const box = testBox(root), db = new Db(path.join(root, 'real.db')), setup = new Setup(db, box, new Toolbox(path.join(root, 'rt'), fetch), '1')
    expect(await box.check()).toMatchObject({ state: 'off', part: 'notice' })
    expect(existsSync(path.join(root, 'sandbox'))).toBe(false)
    const s = await setup.accept()
    expect(s.ready).toBe(true)
    expect(item(s, 'windows').text).toMatch(/^Windows 11.*build \d+\.\d+\.$/)
    await box.stopAll()
    db.close()
  })

  it('says after an update of Windows or Zorqel that something changed', async () => {
    const a = make(() => OK)
    await a.setup.accept()
    const off: SandboxStatus = { state: 'off', reason: 'Broken.', part: 'test' }, b = make(() => off, pc(26100, 10_500), a.db)
    await b.setup.begin()
    expect(await b.setup.state()).toMatchObject({ changed: true, ready: false })
    const c = make(() => off, pc(26100, 9999), a.db, '2')
    await c.setup.begin()
    expect((await c.setup.state()).changed).toBe(true)
    const same = make(() => OK, pc(26100, 9999), a.db)
    await same.setup.begin()
    expect((await same.setup.state()).changed).toBe(false)
  })
})

describe('what is missing', () => {
  const state = async (windows: WindowsInfo, status: SandboxStatus) => { const { setup } = make(() => status, windows); return setup.accept() }
  it('is said in plain words, with one button where something can be done', async () => {
    const old = await state(pc(26100, 100), { state: 'off', reason: 'x', part: 'support' })
    expect(item(old, 'windows')).toMatchObject({ state: 'action', text: expect.stringContaining('at least 26100.9278'), fix: { id: 'update' } })
    expect(item(old, 'support').fix).toBeUndefined()
    const ten = await state(pc(19045, 5000), { state: 'off', reason: 'x', part: 'support' })
    expect([item(ten, 'windows').state, item(ten, 'windows').fix, item(ten, 'test').state]).toEqual(['unsupported', undefined, 'unsupported'])
    expect(item(await state(pc(26100, 9999, { arch: 'ARM64' }), { state: 'off', reason: 'x', part: 'support' }), 'windows').state).toBe('unsupported')
    const files = await state(pc(26100, 9999), { state: 'off', reason: 'A part of the sandbox is missing.', part: 'files' })
    expect(item(files, 'support')).toMatchObject({ state: 'action', fix: { id: 'repair' } })
    const test = await state(pc(26100, 9999), { state: 'off', reason: 'It did not block a file.', part: 'test' })
    expect([item(test, 'support').state, item(test, 'test').text]).toEqual(['ready', 'It did not block a file.'])
  })

  it('the real test counts more than the version number', async () => {
    const s = await state(pc(26100, 100), OK)
    expect([s.ready, item(s, 'windows').state]).toEqual([true, 'ready'])
    expect(judgeWindows(pc(99_999, 1)).state).toBe('unknown')
    expect(item(await state(pc(99_999, 1), { state: 'off', reason: 'No.', part: 'support' }), 'support')).toMatchObject({ state: 'action', text: 'No.' })
  })

  it('Windows Sandbox is optional, and not there on Home', async () => {
    expect(item(await state(pc(26100, 9999), OK), 'extra').state).toBe('optional')
    expect(item(await state(pc(26100, 9999, { edition: 'Core' }), OK), 'extra').state).toBe('unsupported')
    expect(['Professional', 'Enterprise', 'Education', 'Core', 'CoreCountrySpecific'].map(hasWindowsSandbox)).toEqual([true, true, true, false, false])
  })

  it('repair cleans up and tests again', async () => {
    let status: SandboxStatus = { state: 'off', reason: 'x', part: 'test' }
    const { setup, box } = make(() => status)
    await setup.accept()
    status = OK
    expect([(await setup.repair()).ready, box.tidied, box.used]).toEqual([true, 1, 2])
  })
  it('reads the version of this Windows', async () => { expect((await readWindows())!.build).toBeGreaterThan(20_000) })
})

it('the report has no keys, no name and no private folders', async () => {
  const { setup } = make(() => ({ state: 'off', part: 'test', reason: `Failed in ${homedir()}\\secret project\\a.txt for ${userInfo().username}, key sk-abcdefghijklmnopqrstuvwx, also D:\\Clients\\Miller` }))
  await setup.accept()
  const r = await setup.report()
  expect(r).toContain('Real test: action. Failed in <folder>')
  expect(r).toContain('26100.9999')
  expect(r).not.toMatch(new RegExp(`secret project|sk-abc|Miller|\\\\Users\\\\|${userInfo().username.replace(/\W/g, '.')}`, 'i'))
  expect(cleanReport('C:\\Windows\\System32 is fine')).toContain('C:\\Windows')
})

describe('tools for projects', () => {
  /** A small archive in the form of the official one. */
  function archive(inner: string, files: Record<string, string>): Buffer {
    const at = path.join(root, `a${n++}`), src = path.join(at, 'src'), zip = path.join(at, 'x.zip')
    for (const [f, t] of Object.entries(files)) { mkdirSync(path.dirname(path.join(src, inner, f)), { recursive: true }); writeFileSync(path.join(src, inner, f), t) }
    execFileSync(path.join(process.env.SystemRoot!, 'System32', 'tar.exe'), ['-a', '-cf', zip, '-C', src, '.'])
    return readFileSync(zip)
  }
  const box = (body: Buffer, change: object = {}, status = 200) => {
    const folder = path.join(root, `tools${n++}`), offer = { ...OFFERS.python, size: body.length, hash: ['sha256', createHash('sha256').update(body).digest('hex')] as ['sha256', string], inner: 'tools', ...change }
    const get: FetchLike = async () => new Response(new Uint8Array(body), { status })
    return { folder, box: new Toolbox(folder, get, { ...OFFERS, python: offer }, () => '') }
  }
  const good = () => archive('tools', { 'python.exe': 'exe', 'Lib/x.py': '1' })

  it('are added to Zorqel\'s own folder, and can be removed', async () => {
    const { box: t, folder } = box(good()), seen: number[] = []
    t.onProgress = (_id, done, total) => seen.push(done / total)
    expect([t.has('python'), t.paths()]).toEqual([false, []])
    await Promise.all([t.get('python'), t.get('python')])
    expect([t.has('python'), t.list()[0]!.where, readdirSync(folder), seen.at(-1)]).toEqual([true, 'zorqel', ['python-3.13.17'], 1])
    expect(t.paths()).toEqual([path.join(folder, 'python-3.13.17')])
    t.remove('python')
    expect(t.has('python')).toBe(false)
  })

  it('are refused when the file is not the official one, and nothing stays', async () => {
    const body = good()
    for (const [change, status, why] of [[{ hash: ['sha256', '0'.repeat(64)] }, 200, 'not the official Python'], [{ size: 10 }, 200, 'larger than the official'], [{}, 404, 'answered with 404'], [{ exe: 'other.exe' }, 200, 'not complete']] as const) {
      const { box: t, folder } = box(body, change, status)
      await expect(t.get('python')).rejects.toThrow(why)
      expect([t.has('python'), readdirSync(folder)]).toEqual([false, []])
    }
  })

  it('go on where they stopped when the connection is lost', async () => {
    const body = good(), folder = path.join(root, `tools${n++}`), asked: (string | null)[] = []
    const get: FetchLike = async (_u, init) => {
      const range = new Headers(init?.headers).get('range'), from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0)
      asked.push(range)
      const part = body.subarray(from, asked.length < 3 ? from + Math.ceil(body.length / 3) : undefined)
      return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(part)); if (asked.length < 3) setTimeout(() => c.error(new Error('reset')), 5); else c.close() } }), { status: from ? 206 : 200 })
    }
    const t = new Toolbox(folder, get, { ...OFFERS, python: { ...OFFERS.python, size: body.length, hash: ['sha256', createHash('sha256').update(body).digest('hex')], inner: 'tools' } }, () => '')
    t.pause = 1
    await t.get('python')
    expect([t.has('python'), asked.length, asked[0], asked[2]]).toEqual([true, 3, null, `bytes=${Math.ceil(body.length / 3) * 2}-`])
  })

  it('the user\'s own come first, and leftovers of an interrupted download go', () => {
    const folder = path.join(root, 'left'), own = path.join(root, 'own')
    mkdirSync(path.join(folder, 'part-node-1'), { recursive: true }); mkdirSync(own); writeFileSync(path.join(own, 'python.exe'), 'x')
    const t = new Toolbox(folder, fetch, OFFERS, () => own)
    expect([t.list().map((x) => x.where), readdirSync(folder)]).toEqual([['pc', 'none', 'none'], []])
  })

  it('are noticed in commands', () => {
    expect(['python a.py', 'pip install x', 'cd app; npm test', 'cmd /c node x.js', 'npx vite', 'git status', 'python -m venv .venv; .venv\\Scripts\\python x.py'].map((c) => toolsIn(c).join())).toEqual(['python', 'python', 'node', 'node', 'node', 'git', 'python'])
    expect(['.venv\\Scripts\\python a.py', 'echo "python is nice"', 'Get-Content node.txt', 'dotnet run', 'Write-Output git'].map((c) => toolsIn(c).join())).toEqual(['', '', '', '', ''])
  })
})

describe('a task that needs a missing tool', () => {
  let k: Awaited<ReturnType<typeof brainKit>>
  beforeAll(async () => { k = await brainKit('missing') })
  afterEach(async (ctx) => { await k.after(ctx.task.result?.state === 'fail', ctx.task.name) })
  afterAll(() => k.close())
  const box = (get: () => Promise<void>) => { let there = false; const t = { asked: 0, has: () => there, paths: () => [], list: () => [{ id: 'python', name: 'Python', version: '3', by: 'PSF', from: 'nuget.org', size: 15e6, about: 'Runs Python.', where: 'none', busy: false }], async get() { t.asked++; await get(); there = true } }; return t as unknown as Toolbox & { asked: number } }

  it('asks first, gets it after a yes, and then runs the command', async () => {
    const t = box(async () => {})
    k.kit.toolbox = t
    k.plays(shell('python -c "print(41 + 1)"'), say('Done.'))
    const id = k.brain.start({ projectId: k.project({}).id, modelRef: k.main, text: 'Go.' }).id, d = await k.asked(id)
    expect(d).toMatchObject({ kind: 'tool', title: 'This needs Python', text: expect.stringMatching(/from PSF \(nuget\.org, 15 MB\)[\s\S]*No administrator rights, no restart/) })
    expect(t.asked).toBe(0)
    k.brain.decide({ taskId: id, id: d.id, choice: 'get' })
    await k.ended(id)
    expect([t.asked, k.tools(id)[0]!.status, k.tools(id)[0]!.output.trim()]).toEqual([1, 'done', '42'])
  })

  it('does not run and does not ask again after a no, and explains a failed download', async () => {
    const t = box(async () => {})
    k.kit.toolbox = t
    k.plays(shell('python -V'), shell('python -c 1'), say('Done.'))
    let id = k.brain.start({ projectId: k.project({}).id, modelRef: k.main, text: 'Go.' }).id, d = await k.asked(id)
    k.brain.decide({ taskId: id, id: d.id, choice: 'no' })
    await k.ended(id)
    expect([t.asked, k.tools(id).map((x) => x.status)]).toEqual([0, ['failed', 'failed']])
    expect(k.tools(id)[1]!.output).toContain('the user did not want it now')
    k.kit.toolbox = box(async () => { throw new Error('Python was not added. The file is not the official Python 3, so it was deleted.') })
    k.plays(shell('python -V'), say('Done.'))
    id = k.brain.start({ projectId: k.project({}).id, modelRef: k.main, text: 'Go.' }).id
    d = await k.asked(id)
    k.brain.decide({ taskId: id, id: d.id, choice: 'get' })
    await k.ended(id)
    expect(k.tools(id)[0]!.output).toContain('not the official Python')
  })
})
