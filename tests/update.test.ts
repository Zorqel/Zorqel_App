import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Db } from '../src/main/db'
import { isNewer, Updater } from '../src/main/update'

const root = mkdtempSync(path.join(tmpdir(), 'zorqel-update-')), FILE = Buffer.from('the new installer '.repeat(5000)), HASH = createHash('sha256').update(FILE).digest('hex'), dbs: Db[] = []
let server: Server, url = '', n = 0, answer: (path: string) => { status?: number; body: unknown }, asked: { path: string; headers: any }[] = []
beforeAll(async () => {
  server = createServer((q, r) => { asked.push({ path: q.url!, headers: q.headers }); const a = answer(q.url!); r.writeHead(a.status ?? 200); r.end(Buffer.isBuffer(a.body) ? a.body : JSON.stringify(a.body)) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close(); for (const d of new Set(dbs)) d.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })
const release = (version: string, change: object = {}, body: object = {}) => ({ tag_name: `v${version}`, draft: false, body: '## New\n- better', assets: [{ name: 'SHA256.txt', size: 90, digest: 'sha256:' + 'a'.repeat(64), browser_download_url: 'x' }, { name: `Zorqel-Setup-${version}.exe`, size: FILE.length, digest: `sha256:${HASH}`, browser_download_url: `${url}/v${version}/Zorqel-Setup-${version}.exe`, ...change }], ...body })
function make(version = '0.1.1-beta', db = new Db(path.join(root, `${n++}.db`))) {
  dbs.push(db)
  const folder = path.join(root, `u${n++}`), ran: string[] = [], u = new Updater(db, version, folder, fetch as any, { latest: `${url}/latest`, files: `${url}/`, page: 'https://github.com/x/' }, (f) => { ran.push(f) })
  return { u, folder, ran, db }
}

it('compares versions, with a finished one after its betas', () => {
  const order = ['0.1.0-beta', '0.1.1-beta', '0.1.1-beta.2', '0.1.1-rc.1', '0.1.1', '0.2.0-beta', '0.10.0', '1.0.0-beta', '1.0.0']
  for (let i = 1; i < order.length; i++) expect([order[i], isNewer(order[i]!, order[i - 1]!), isNewer(order[i - 1]!, order[i]!)]).toEqual([order[i], true, false])
  expect([isNewer('1.0.0', '1.0.0'), isNewer('latest', '0.1.0'), isNewer('9.9', '0.1.0')]).toEqual([false, false, false])
})

it('finds a new version, gets it, and starts it only after the user said so and Zorqel is closed', async () => {
  answer = (p) => (p === '/latest' ? { body: release('0.1.2-beta') } : { body: FILE })
  const { u, folder, ran } = make(), seen: number[] = []
  u.onChange = (s) => { if (s.progress !== null) seen.push(s.progress) }
  asked = []
  expect(await u.check()).toMatchObject({ current: '0.1.1-beta', found: { version: '0.1.2-beta', size: FILE.length, notes: '## New\n- better', page: 'https://github.com/x/v0.1.2-beta' }, ready: false })
  expect([asked.length, asked[0]!.headers['user-agent'], JSON.stringify(asked[0]!.headers).includes('0.1.1')]).toEqual([1, 'Zorqel', false])
  await expect(u.prepare()).rejects.toThrow('Download the new version first')
  await u.download()
  expect([u.state().ready, readdirSync(folder), ran, seen.length > 0]).toEqual([true, ['Zorqel-Setup-0.1.2-beta.exe'], [], true])
  u.finish()
  expect(ran).toEqual([])
  await u.prepare()
  expect(ran).toEqual([])
  u.finish()
  expect(ran).toEqual([path.join(folder, 'Zorqel-Setup-0.1.2-beta.exe')])
})

it('refuses a file that is not the published one, before and after the download', async () => {
  const { u, folder } = make()
  for (const bad of [Buffer.concat([FILE.subarray(1), Buffer.from('X')]), FILE.subarray(0, 500), Buffer.concat([FILE, FILE])]) {
    answer = (p) => (p === '/latest' ? { body: release('0.1.2-beta') } : { body: bad })
    await u.check()
    await expect(u.download()).rejects.toThrow(/deleted/)
    expect([u.state().ready, readdirSync(folder), u.state().error !== '']).toEqual([false, [], true])
  }
  answer = () => ({ body: FILE })
  await u.download()
  writeFileSync(path.join(folder, 'Zorqel-Setup-0.1.2-beta.exe'), 'changed')
  await expect(u.prepare()).rejects.toThrow('changed after the download')
  expect([existsSync(path.join(folder, 'Zorqel-Setup-0.1.2-beta.exe')), u.waiting]).toEqual([false, null])
})

it('takes only the installer of the project, and no old, equal or unfinished version', async () => {
  for (const change of [{ browser_download_url: 'https://evil.example/Zorqel-Setup-0.1.2-beta.exe' }, { digest: null }, { name: 'Other.exe' }, { size: 5_000_000_000 }]) {
    answer = () => ({ body: release('0.1.2-beta', change) })
    const { u } = make()
    await expect(u.check()).rejects.toThrow('could not be checked')
    expect(u.state().found).toBeNull()
  }
  for (const r of [release('0.1.0-beta'), release('0.1.1-beta'), release('0.2.0', {}, { draft: true }), release('../../x')]) { answer = () => ({ body: r }); expect((await make().u.check()).found).toBeNull() }
  for (const [status, body, says] of [[403, {}, 'per hour'], [500, {}, '500'], [200, { a: 1 }, 'could not be read']] as const) { answer = () => ({ status, body }); await expect(make().u.check()).rejects.toThrow(says) }
})

it('looks by itself only when it may, stays quiet about errors, and clears old files', async () => {
  answer = () => ({ body: release('0.1.2-beta') })
  const a = make()
  a.u.setAuto(false); asked = []
  a.u.watch(10); await new Promise((r) => setTimeout(r, 150)); a.u.dispose()
  expect([asked.length, a.u.state().auto]).toEqual([0, false])
  const later = make('0.1.1-beta', a.db)
  expect(later.u.state().auto).toBe(false)
  later.u.setAuto(true); later.u.watch(10); await new Promise((r) => setTimeout(r, 300)); later.u.dispose()
  expect([asked.length, later.u.state().found?.version]).toEqual([1, '0.1.2-beta'])
  answer = () => ({ status: 500, body: {} })
  const c = make(); c.u.watch(10); await new Promise((r) => setTimeout(r, 200)); c.u.dispose()
  expect(c.u.state()).toMatchObject({ found: null, error: '' })
  const old = path.join(root, 'old'); mkdirSync(old); writeFileSync(path.join(old, 'x.exe'), 'x')
  new Updater(c.db, '1.0.0', old, fetch as any)
  expect(existsSync(old)).toBe(false)
  expect(readFileSync('src/main/update.ts', 'utf8')).toContain("'--updated'")
})
