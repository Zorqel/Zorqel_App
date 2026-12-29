import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CleanTest, config, finished, hardware, isInstaller, type Machine } from '../src/main/clean/clean'
import { openFrom } from '../src/main/clean/machine'
import { Db } from '../src/main/db'
import type { CleanRun } from '../src/shared/types'
import { testBox } from './box'

const dbs: Db[] = []
const root = mkdtempSync(path.join(tmpdir(), 'zorqel-clean-')), box = testBox(root)
let n = 0
beforeAll(async () => { expect((await box.check()).state).toBe('ready') })
afterAll(async () => { await box.stopAll(); for (const d of new Set(dbs)) d.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==', 'base64')
function project(files: Record<string, string | Buffer>) {
  const folder = path.join(root, `p${n++}`)
  for (const [f, t] of Object.entries({ 'readme.txt': '', ...files })) { mkdirSync(path.dirname(path.join(folder, f)), { recursive: true }); writeFileSync(path.join(folder, f), t) }
  return { id: `id${n}`, folder }
}
/** Windows Sandbox is played by the test. `guest` gets the folders and does what the clean Windows would do. */
function machine(guest: (at: string, end: () => void) => void, change: Partial<Machine> = {}) {
  const m: Machine & { ids: string[]; closed: string[][]; started: string } = { ids: [], closed: [], started: '', offered: async () => true, on: () => true, lacks: async () => null, open: async () => m.ids, start: (f: string) => { m.started = readFileSync(f, 'utf8'); m.ids = ['77']; guest(path.dirname(f), () => { m.ids = m.ids.filter((x) => x !== '77') }) }, close: async (ids: string[]) => { m.closed.push(ids); m.ids = m.ids.filter((x) => !ids.includes(x)) }, turnOn: async () => 'restart' as const, ...change }
  return m
}
function make(m: Machine, db = new Db(path.join(root, `${n++}.db`)), booted = () => 1000) {
  dbs.push(db)
  const seen: CleanRun[] = [], t = new CleanTest(db, m, path.join(root, `work${n++}`), (r) => { seen.push(r) }, booted)
  t.every = 20
  const end = async () => { const until = Date.now() + 40_000; while (!seen.length || !['finished', 'failed'].includes(seen.at(-1)!.state)) { if (Date.now() > until) throw new Error(JSON.stringify(seen.at(-1))); await new Promise((r) => setTimeout(r, 20)) } return seen.at(-1)! }
  return { t, seen, end, db }
}
const RESULT = { step: 'finished', windows: '10.0.1', started: true, running: true, exit: null, windowTitles: 'My app', installed: null, problems: [], pictures: 0, done: true }
const says = (r: object) => (at: string, end: () => void) => { writeFileSync(path.join(at, 'out', 'result.json'), JSON.stringify({ ...RESULT, ...r })); const t = setInterval(() => { if (existsSync(path.join(at, 'in', 'close'))) { clearInterval(t); end() } }, 10) }

describe('a clean test', () => {
  it('copies only the finished program, read-only and without the internet, and leaves nothing behind', async () => {
    const p = project({ 'dist/app.exe': 'exe', 'dist/data/a.txt': '1', 'dist/.env': 'KEY=1', 'dist/node_modules/x.js': '1', 'src/secret.py': '1' })
    symlinkSync(p.folder, path.join(p.folder, 'dist', 'link'), 'junction')
    let inside: string[] = []
    const m = machine((at, end) => { inside = readdirSync(path.join(at, 'build'), { recursive: true }).map(String).sort(); says({})(at, end) }), { t, end } = make(m)
    await t.start(p, 'dist/app.exe', false)
    expect(await end()).toMatchObject({ state: 'finished', windowTitles: ['My app'], installed: [], verdict: 'It started on a clean Windows and was still running at the end.' })
    expect(inside).toEqual(['app.exe', 'data', path.join('data', 'a.txt')])
    expect(m.started).toMatch(/<Networking>Disable<[\s\S]*<ClipboardRedirection>Disable</)
    expect([...m.started.matchAll(/C:\\Zorqel\\(\w+)<\/SandboxFolder><ReadOnly>(\w+)/g)].map((x) => `${x[1]} ${x[2]}`)).toEqual(['in true', 'build true', 'out false'])
    await t.stop()
    expect([m.closed, readdirSync(path.dirname(path.dirname((t as any).folder + '/x')))].flat().filter((x) => String(x).length > 30)).toEqual([])
    expect(config('C:\\a & b')).toContain('C:\\a &amp; b')
  })

  it('says in plain words what happened', async () => {
    for (const [r, verdict] of [[{ started: false, running: false, problems: 'It did not start: x' }, 'It did not start on a clean Windows.'], [{ running: false, exit: 3 }, 'exit code 3'], [{ running: false, exit: 0 }, 'ended normally'], [{ problems: ['Faulting application'] }, 'Windows reported problems'], [{ installed: ['My App 1.0'] }, 'It installed: My App 1.0.']] as const) {
      const { t, end } = make(machine(says(r)))
      await t.start(project({ 'a.exe': 'x' }), 'a.exe', false)
      expect((await end()).verdict).toContain(verdict)
    }
  })

  it('does not trust what comes out', async () => {
    const secret = path.join(root, 'secret.png')
    writeFileSync(secret, PNG)
    const { t, end } = make(machine((at, done) => {
      writeFileSync(path.join(at, 'out', 'picture-1.png'), PNG)
      writeFileSync(path.join(at, 'out', 'picture-2.png'), '<script>')
      try { symlinkSync(secret, path.join(at, 'out', 'picture-3.png'), 'file') } catch { /* Windows allows this only with a right. */ }
      says({ pictures: 3, windowTitles: ['x'.repeat(5000)], evil: 1 })(at, done)
    }))
    await t.start(project({ 'a.exe': 'x' }), 'a.exe', false)
    const r = await end()
    expect([r.pictures.length, r.windowTitles[0]!.length]).toEqual([1, 200])
    const bad = make(machine((at, done) => { writeFileSync(path.join(at, 'out', 'result.json'), '{"done":true,"step":"hacked"}'); setTimeout(done, 200) }))
    await bad.t.start(project({ 'a.exe': 'x' }), 'a.exe', false)
    expect(await bad.end()).toMatchObject({ started: false, verdict: 'The test ended before the program was started.' })
  })

  it('never touches a Windows Sandbox that was open before, and closes its own', async () => {
    const m = machine(says({}))
    m.ids = ['5']
    const a = make(m)
    await expect(a.t.start(project({ 'a.exe': 'x' }), 'a.exe', false)).rejects.toThrow('already open')
    expect([m.closed, m.started]).toEqual([[], ''])
    // One that does not shut down by itself.
    const stuck = machine((at) => says({})(at, () => {})), b = make(stuck)
    b.t.goodbye = 200
    await b.t.start(project({ 'a.exe': 'x' }), 'a.exe', false)
    await expect(b.t.start(project({ 'a.exe': 'x' }), 'a.exe', false)).rejects.toThrow('already running')
    expect((await b.end()).state).toBe('finished')
    expect(stuck.closed).toEqual([['77']])
  })

  it('stays open until the user ends it, and explains a Windows Sandbox that does not answer', async () => {
    const m = machine(says({ done: false, step: 'watching' })), { t, seen, end } = make(m)
    await t.start(project({ 'a.exe': 'x' }), 'a.exe', true)
    await new Promise((r) => setTimeout(r, 400))
    expect(seen.at(-1)!.state).toBe('running')
    await t.stop()
    expect((await end()).state).toBe('finished')
    const silent = make(machine(() => {}))
    silent.t.patience = 100
    await silent.t.start(project({ 'a.exe': 'x' }), 'a.exe', false)
    expect(await silent.end()).toMatchObject({ state: 'failed', verdict: expect.stringContaining('did not answer') })
    await expect(t.start(project({ 'a.txt': 'x' }), '../x.exe', false)).rejects.toThrow('Choose a program')
  })
})

describe('turning it on', () => {
  it('waits for the restart, and then continues with the same program', async () => {
    let on = false, boot = 1000
    const p = project({ 'dist/a.exe': 'x' }), m = machine(says({}), { on: () => on, turnOn: async () => { on = true; return 'restart' } }), a = make(m, undefined, () => boot)
    expect(await a.t.info(p)).toMatchObject({ offered: true, on: false, restart: false, files: ['dist/a.exe'] })
    let marked = 0
    expect(await a.t.turnOn(p.id, 'dist/a.exe', () => { marked++ })).toBe('restart')
    expect([marked, (await a.t.info(p)).restart, (await a.t.info(p)).on, await a.t.ready()]).toEqual([1, true, false, null])
    boot = 1010 // The clock was set. That is no restart.
    expect(await a.t.ready()).toBeNull()
    boot = 9000
    const b = make(m, a.db, () => boot)
    expect(await b.t.ready()).toEqual({ projectId: p.id, file: 'dist/a.exe' })
    expect(await b.t.info(p)).toMatchObject({ on: true, restart: false, waiting: 'dist/a.exe' })
    await b.t.start(p, 'dist/a.exe', false)
    await b.end()
    expect(await b.t.ready()).toBeNull()
  })

  it('changes nothing after a no, and explains a refusal of Windows and missing hardware', async () => {
    let marked = 0
    const p = project({}), no = make(machine(says({}), { on: () => false, turnOn: async () => 'cancelled' })), bad = make(machine(says({}), { on: () => false, turnOn: async () => 'failed', lacks: async () => 'Virtualization is turned off on this PC.' }))
    expect(await no.t.turnOn(p.id, '', () => { marked++ })).toBe('cancelled')
    await expect(bad.t.turnOn(p.id, '', () => { marked++ })).rejects.toThrow('Turn Windows features on or off')
    expect([marked, await no.t.ready(), (await bad.t.info(p)).lacks]).toEqual([0, null, 'Virtualization is turned off on this PC.'])
    expect((await make(machine(says({}), { offered: async () => false })).t.info(p)).offered).toBe(false)
    expect([hardware(true, 5e9), hardware(null, 5e9), hardware(false, 5e9)?.slice(0, 14), hardware(true, 1e8)?.includes('disk')]).toEqual([null, null, 'Virtualization', true])
  })
})

it('finds finished programs, and knows its own windows by name', () => {
  const p = project({ 'dist/App.exe': '', 'Setup.msi': '', 'index.html': '', 'about.html': '', '.venv/Scripts/python.exe': '', 'node_modules/a/b.exe': '', 'unins000.exe': '' })
  expect(finished(p.folder)).toEqual(['dist/App.exe', 'Setup.msi', 'index.html'])
  expect(['Setup.msi', 'dist/MyInstaller.exe', 'App.exe'].map(isInstaller)).toEqual([true, true, false])
  expect(openFrom('"WindowsSandboxClient.exe","12","Console","1","9 K"\n"WindowsSandboxServer.exe","13","Console","1","9 K"\n"WindowsSandboxRemoteSession.exe","14","Console","1","9 K"\nINFO: No tasks')).toEqual(['12', '14'])
})

describe('the script for the clean Windows, run for real in Zorqel\'s sandbox', () => {
  const CSC = path.join(process.env.SystemRoot!, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  const real = async (code: string | null, file = 'dist/a.exe', stay = false) => {
    const p = project(code === null ? { 'dist/a.exe': 'this is no program' } : { 'dist/a.cs': code })
    if (code) execFileSync(CSC, ['-nologo', '-target:winexe', '-out:a.exe', 'a.cs'], { cwd: path.join(p.folder, 'dist') })
    // No pictures of the real screen, no shutdown of the real Windows.
    const m = machine((at, end) => { const job = JSON.parse(readFileSync(path.join(at, 'in', 'job.json'), 'utf8')); writeFileSync(path.join(at, 'in', 'job.json'), JSON.stringify({ ...job, seconds: 5, pictures: false, shutdown: false, place: at })); void box.run({ project: 'guest', folder: at, command: `& '${path.join(at, 'in', 'run.ps1')}' -Root '${at}'`, ms: 40_000 }).then(end) })
    const { t, end, seen } = make(m)
    await t.start(p, file, stay)
    if (stay) { while (seen.at(-1)?.state !== 'running' || !seen.at(-1)!.started) await new Promise((r) => setTimeout(r, 50)); await t.stop() }
    return end()
  }
  const FORM = 'using System.Windows.Forms; class A { [System.STAThread] static void Main() { Application.Run(new Form { Text = "Hello clean" }); } }'
  it('sees a window, an exit code, and a file that is no program', async () => {
    const [good, bad, none, open] = await Promise.all([real(FORM), real('class A { static int Main() { return 4; } }'), real(null), real(FORM, undefined, true)])
    expect(good).toMatchObject({ started: true, running: true, exit: null, verdict: 'It started on a clean Windows and was still running at the end.' })
    expect(good.windowTitles).toContain('Hello clean')
    expect(good.windows).toMatch(/^10\.0\.\d+/)
    expect(bad).toMatchObject({ started: true, running: false, exit: 4 })
    expect(none).toMatchObject({ started: false, verdict: 'It did not start on a clean Windows.' })
    expect(none.problems[0]).toContain('It did not start')
    expect(open).toMatchObject({ state: 'finished', running: true })
  }, 60_000)
})
