import { rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { httpError } from '../src/main/providers/common'
import { serverInfo } from '../src/main/served'
import { Share } from '../src/main/share'
import { connectStrata } from '../src/main/strata/connect'
import { readTelemetry } from '../src/main/strata/monitor'
import { Strata, type StrataOptions } from '../src/main/strata/strata'
import { BUILT_IN, type Monitor } from '../src/shared/types'
import { makeApp } from './setup'
import { strataKit } from './strata-kit'

// What the engine says about itself, here and on a device that uses the model from there.
const open: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const c of open.splice(0).reverse()) await c() })
const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => r(port)) }) })
const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 500 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10)); expect(await ok()).toBe(true) }

async function setUp(mode: Record<string, unknown> = {}, more: StrataOptions = {}) {
  const kit = await strataKit(['1.0.0']), app = makeApp(), strata = new Strata(kit.root, fetch, { ...kit.options, releases: kit.releases, ...more })
  kit.mode(mode)
  connectStrata(strata, app.connections, app.gateway)
  open.push(async () => { await strata.dispose(); await app.close(); await kit.close(); rmSync(kit.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })
  return { kit, app, strata, ref: () => app.connections.models().find((m) => m.connectionId === BUILT_IN)!.id }
}
async function shared(mode: Record<string, unknown> = {}, more: StrataOptions = {}) {
  const s = await setUp(mode, more), port = await freePort(), other = makeApp()
  s.app.db.run("INSERT INTO settings VALUES ('share', ?)", JSON.stringify({ port }))
  await s.strata.install(s.kit.mine)
  const share = new Share(s.app.db, s.app.vault, s.app.connections, s.app.gateway, { networks: () => [{ id: 'Home', address: '127.0.0.1', encrypted: false }], slowMs: 1 })
  open.push(() => other.close(), () => share.dispose())
  await share.turnOn('Home')
  const base = `http://127.0.0.1:${port}/v1`
  return { ...s, share, other, base, from: await other.connect(base, 'fake-qwen', 'custom', await share.key()) }
}

describe('the monitor', () => {
  it('reads what the engine reports, and guesses nothing', () => {
    const idle = { model: { context: 131072 }, work: { active: 0, queued: 0, requests: [] }, rates: { answer_tok_s: null, prefill_tok_s: null }, devices: [{ name: 'Card', mem_used: 15, mem_total: 17, util: 0, temp: 29 }], ram: { used: 21, total: 34 }, recent: [] }
    expect(readTelemetry(idle)).toEqual({ reading: null, writing: null, context: 131072, used: null, active: 0, last: null, card: { name: 'Card', used: 15, total: 17, load: 0, temperature: 29 }, memory: { used: 21, total: 34 } })
    expect(readTelemetry({ ...idle, work: { active: 1, requests: [{ prompt_tokens: 83369 }] }, rates: { answer_tok_s: 86.1, prefill_tok_s: 2596 }, recent: [{ prompt_tokens: 1000, reused: 200, output_tokens: 600, prompt_ms: 400, decode_ms: 6000 }] }))
      .toMatchObject({ reading: 2596, writing: 86.1, used: 83369, active: 1, last: { reading: 2000, writing: 100, used: 1600 } })
    const nothing = { reading: null, writing: null, context: null, used: null, active: null, last: null, card: null, memory: null }
    for (const bad of [null, 'x', [], {}, { devices: 5, recent: 'x', work: null, ram: {} }, { rates: { answer_tok_s: '86', prefill_tok_s: Number.NaN }, model: { context: -1 } }]) expect(readTelemetry(bad), JSON.stringify(bad)).toEqual(nothing)
    // A card that says only a part of it.
    expect(readTelemetry({ devices: [{ mem_used: 15, temp: null }] }).card).toEqual({ name: null, used: 15, total: null, load: null, temperature: null })
  })

  it('follows the model from the installation to its end', async () => {
    const { kit, strata, app, ref } = await setUp({ slow: 1500 })
    expect(await strata.monitor()).toMatchObject({ phase: 'none', active: null, card: null })
    await strata.install(kit.mine)
    expect(await app.connections.monitor(ref())).toMatchObject({ phase: 'ready', context: 131_072, active: 0, waiting: 0, card: { temperature: 50, load: 1 } })
    const ask = async () => { for await (const e of app.gateway.stream({ modelRef: ref(), system: '', turns: [{ role: 'user', text: 'Hi', images: [] }], tools: [], thinkTokens: 0 }, AbortSignal.timeout(10_000))) void e }
    const answer = ask()
    let seen: Monitor | null = null
    await until(async () => { seen = await strata.monitor(); return seen.active === 1 })
    expect(seen).toMatchObject({ writing: 86.1, reading: 2596, used: 83369 })
    await answer
    await until(async () => { seen = await strata.monitor(); return seen.active === 0 })
    expect(seen).toMatchObject({ writing: null, used: null, last: { writing: 100, reading: 2000 } })
    await strata.stop()
    expect(await strata.monitor()).toMatchObject({ phase: 'stopped', context: null, card: null, memory: null })
  }, 30_000)

  it('says that nothing is known when the engine does not answer that', async () => {
    const { kit, strata } = await setUp({ silent: true })
    await strata.install(kit.mine)
    expect(await strata.monitor()).toEqual({ phase: 'ready', reading: null, writing: null, context: null, used: null, active: null, waiting: null, last: null, card: null, memory: null })
  })

  it('asks the engine at most once a second, never loads the model and never keeps it loaded', async () => {
    const { kit, strata } = await setUp({}, { minuteMs: 200 })
    strata.setIdle(0)
    await strata.install(kit.mine)
    const { baseUrl, apiKey } = strata.address()!, asked = async () => ((await (await fetch(`${baseUrl}/telemetry`, { headers: { authorization: `Bearer ${apiKey}` } })).json()) as { asked: number }).asked
    const before = await asked()
    await Promise.all(Array.from({ length: 50 }, () => strata.monitor()))
    expect(await asked() - before, 'one for all, and the one of this test').toBe(2)
    strata.setIdle(5)
    // Somebody looks all the time. After its "five minutes" (one second here) it goes to sleep anyway.
    await until(async () => (await strata.monitor()).phase === 'asleep')
    for (let i = 0; i < 20; i++) await strata.monitor()
    expect(strata.state().phase).toBe('asleep')
    expect(kit.starts()).toHaveLength(1)
  }, 30_000)
})

describe('the monitor of a shared model', () => {
  it('shows another Zorqel the same, and nothing else', async () => {
    const s = await shared(), key = await s.share.key(), get = (page: string, k: string) => fetch(s.base + page, { headers: { authorization: `Bearer ${k}` } })
    expect(await s.other.connections.monitor(s.from)).toEqual(await s.strata.monitor())
    const raw = await (await get('/monitor', key)).json()
    expect(Object.keys(raw as object).sort()).toEqual(['active', 'card', 'context', 'last', 'memory', 'phase', 'reading', 'used', 'waiting', 'writing'])
    expect(JSON.stringify(raw)).not.toMatch(/[a-z]:\\|127\.0\.0\.1|zorqel-/i)
    expect((await get('/monitor', 'wrong')).status).toBe(401)
    expect((await fetch(`${s.base}/monitor`, { method: 'POST', headers: { authorization: `Bearer ${key}` } })).status).toBe(404)
    // The model info on the other device no longer says that /slots is missing.
    expect((await serverInfo(await s.other.connections.route(s.from), fetch)).problems).toEqual([])
  })

  it('does not load the model for a look, and says when it is stopped', async () => {
    const s = await shared({}, { minuteMs: 20 })
    s.strata.setIdle(5)
    await until(() => s.strata.state().phase === 'asleep')
    expect(await s.other.connections.monitor(s.from)).toMatchObject({ phase: 'asleep', card: null })
    expect(s.strata.state().phase).toBe('asleep')
    await s.strata.stop()
    expect(await s.other.connections.monitor(s.from)).toMatchObject({ phase: 'stopped' })
  })

  it('says why it sees nothing: a new key, or a device that is off', async () => {
    const s = await shared()
    await s.share.newKey()
    await expect(s.other.connections.monitor(s.from)).rejects.toThrow('did not accept the API key')
    await s.share.turnOff()
    await expect(s.other.connections.monitor(s.from)).rejects.toThrow('no model server is running')
  })

  it('leaves other servers alone: one question a minute for an own one, none for a cloud', async () => {
    const asked: string[] = [], app = makeApp()
    let answer: unknown = { error: 'no' }, status = 404
    const server = createServer((q, r) => { asked.push(q.url!); const body = q.url === '/v1/models' ? { data: [{ id: 'm' }] } : answer; r.writeHead(q.url === '/v1/models' ? 200 : status, { 'content-type': 'application/json' }).end(JSON.stringify(body)) })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    open.push(async () => { await app.close(); server.closeAllConnections(); server.close() })
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, times = () => asked.filter((u) => u === '/v1/monitor').length
    const mine = await app.connect(url, 'm')
    for (let i = 0; i < 3; i++) expect(await app.connections.monitor(mine)).toBeNull()
    expect(times()).toBe(1)
    app.db.run('UPDATE connections SET type = ?', 'openai')
    if (!app.connections.model(mine).own) expect(await app.connections.monitor(mine)).toBeNull()
    expect(times()).toBe(1)
    // An answer in another form is not shown.
    status = 200; answer = { phase: 'ready', card: 'big' }
    const second = await app.connect(`${url}/`, 'm')
    expect(await app.connections.monitor(second)).toBeNull()
  })

  it('says that the own server is busy, not that a provider limits it', () => {
    const wait = new Headers({ 'retry-after': '10' })
    expect(httpError(429, '{}', wait, null, true).message).toBe('Your server is busy with other requests. Try again in 10 seconds.')
    expect(httpError(429, '{}', wait, null).message).toContain('limiting requests')
  })
})
