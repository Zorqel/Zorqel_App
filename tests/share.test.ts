import { spawn } from 'node:child_process'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { allowed, readNetworks, Share, type ShareOptions } from '../src/main/share'
import { connectStrata } from '../src/main/strata/connect'
import { Strata } from '../src/main/strata/strata'
import type { ShareNetwork } from '../src/shared/types'
import { makeApp } from './setup'
import { strataKit } from './strata-kit'

// Other devices use the built-in model. The tests stay on 127.0.0.1, so Windows asks nothing.
const open: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const c of open.splice(0).reverse()) await c() })
const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => r(port)) }) })

async function setUp(mode: Record<string, unknown> = {}, more: ShareOptions = {}) {
  const kit = await strataKit(['1.0.0']), app = makeApp(), port = await freePort(), networks: ShareNetwork[] = [{ id: 'Home', address: '127.0.0.1', encrypted: false }], awake: boolean[] = []
  kit.mode(mode)
  const strata = new Strata(kit.root, fetch, { ...kit.options, releases: kit.releases })
  connectStrata(strata, app.connections, app.gateway)
  app.db.run("INSERT INTO settings VALUES ('share', ?)", JSON.stringify({ port }))
  const make = () => { const s = new Share(app.db, app.vault, app.connections, app.gateway, { networks: () => networks, awake: (on) => { if (awake.at(-1) !== on) awake.push(on) }, slowMs: 1, watchMs: 20, ...more }); open.push(() => s.dispose()); return s }
  open.push(async () => { await strata.dispose(); await app.close(); await kit.close(); rmSync(kit.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })
  await strata.install(kit.mine)
  const share = make()
  await share.turnOn('Home')
  const key = await share.key(), base = `http://127.0.0.1:${port}`
  const ask = (page: string, init: RequestInit = {}, k: string | null = key) => fetch(base + page, { ...init, headers: { ...(k ? { authorization: `Bearer ${k}` } : {}), 'content-type': 'application/json' } })
  const chat = (body: object = {}, k: string | null = key, signal?: AbortSignal) => ask('/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'x', stream: true, messages: [{ role: 'user', content: 'Hi' }], ...body }), ...(signal ? { signal } : {}) }, k)
  return { kit, app, strata, share, make, networks, awake, port, base, key, ask, chat }
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); expect(ok()).toBe(true) }

describe('sharing', () => {
  it('is off by default, and lets another Zorqel use the model with its real context', async () => {
    const s = await setUp(), other = makeApp()
    open.push(() => other.close())
    expect(s.share.state()).toMatchObject({ status: 'on', address: `${s.base}/v1`, devices: [] })
    const ref = await other.connect(`${s.base}/v1`, 'fake-qwen', 'custom', s.key)
    await other.connections.readContext(ref)
    expect(other.connections.model(ref)).toMatchObject({ tools: 'yes', images: 'no', contextSize: 131_072, contextLive: true })
    let text = ''
    for await (const e of other.gateway.stream({ modelRef: ref, system: 'Be short.', turns: [{ role: 'user', text: 'Hi', images: [] }], tools: [], thinkTokens: 300 }, AbortSignal.timeout(10_000))) if (e.type === 'text') text += e.text
    expect(text).toBe('Hello from 1.0.0')
    expect(s.kit.last(), 'the limit for thinking arrives').toMatchObject({ model: 'fake-qwen', reasoning_budget_tokens: 300 })
    await until(() => s.share.state().devices[0]?.active === 0)
    expect(s.share.state().devices).toMatchObject([{ address: '127.0.0.1' }])
    const app = makeApp(); open.push(() => app.close())
    expect(new Share(app.db, app.vault, app.connections, app.gateway).state()).toMatchObject({ on: false, status: 'off', address: null, keepAwake: false, startWithWindows: null })
  })

  it('answers nothing without the right key, and gets slower with each wrong one', async () => {
    const s = await setUp({}, { slowMs: 40 }), engineKey = s.strata.address()!.apiKey
    for (const k of [null, 'wrong', s.key.slice(0, -1), `${s.key}x`, engineKey]) for (const page of ['/', '/health', '/v1/models', '/props']) {
      if (k !== null && page !== '/v1/models') continue
      const r = await s.ask(page, {}, k)
      expect([r.status, await r.text()], `${k === null ? 'no key' : 'a wrong key'} ${page}`).toEqual([401, expect.stringContaining('key is wrong')])
    }
    expect((await s.chat({}, 'wrong')).status).toBe(401)
    const began = Date.now()
    await s.ask('/v1/models', {}, 'wrong')
    expect(Date.now() - began, 'the tenth wrong key').toBeGreaterThan(1000)
    expect((await s.ask('/v1/models')).status, 'the right key does not wait').toBe(200)
    expect(s.share.state().devices, 'only who had the key is listed').toHaveLength(1)
  }, 30_000)

  it('refuses every page that is not shared, also with the key', async () => {
    const s = await setUp()
    for (const [method, page] of [['GET', '/'], ['GET', '/health'], ['GET', '/config'], ['POST', '/settings'], ['POST', '/mcp'], ['GET', '/slots'], ['GET', '/metrics'], ['GET', '/v1/telemetry'], ['POST', '/v1/messages'], ['POST', '/v1/completions'], ['POST', '/unload'], ['POST', '/load'], ['POST', '/v1/models'], ['GET', '/v1/chat/completions'], ['POST', '/v1/chat/completions/control'], ['GET', '/v1/../config'], ['GET', '//v1/models'], ['OPTIONS', '/v1/models'], ['POST', '/tokenize'], ['GET', '/crash']] as const)
      expect((await s.ask(page, { method })).status, `${method} ${page}`).toBe(404)
    const r = await s.ask('/v1/models')
    expect(r.headers.get('access-control-allow-origin'), 'no web page may read it').toBeNull()
    expect(JSON.stringify(await r.json())).not.toMatch(/[a-z]:\\/i)
    expect(s.strata.state().phase).toBe('ready')
  })

  it('passes on only what a chat needs', () => {
    expect(allowed({ messages: [{ role: 'user', content: 'x', secret: 1 }], stream: 1, web_search: true, mcp_servers: ['x'], conversation: 'c', temperature: 0.5, chat_template_kwargs: { enable_thinking: false, other: 'x' }, tools: [{ type: 'function', function: { name: 'a', parameters: { type: 'object' }, strict: true } }] }))
      .toEqual({ stream: false, temperature: 0.5, messages: [{ role: 'user', content: 'x' }], chat_template_kwargs: { enable_thinking: false }, tools: [{ type: 'function', function: { name: 'a', parameters: { type: 'object' } } }] })
    for (const url of ['http://192.168.0.1/x.png', 'https://example.com/a.png', 'file:///C:/x.png', 'C:\\x.png']) expect(() => allowed({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url } }] }] }), url).toThrow('inside the request')
    expect(() => allowed({ messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'web_search' }] })).toThrow('type "function"')
    for (const bad of [null, [], {}, { messages: [] }, { messages: ['x'] }, { messages: [{ role: 'user', content: 5 }] }]) expect(() => allowed(bad)).toThrow()
  })

  it('refuses requests that are too large or not valid, and more than four at once', async () => {
    const s = await setUp({ slow: 700 })
    const big = await s.ask('/v1/chat/completions', { method: 'POST', body: 'x'.repeat(33_000_000) }).then((r) => r.status, () => 'cut off')
    expect([413, 'cut off']).toContain(big)
    expect((await s.ask('/v1/chat/completions', { method: 'POST', body: '{"messages":' })).status).toBe(400)
    expect((await s.chat({ messages: [] })).status).toBe(400)
    const all = await Promise.all(Array.from({ length: 6 }, async () => { const r = await s.chat(); await r.text(); return r.status }))
    expect(all.sort()).toEqual([200, 200, 200, 200, 429, 429])
    await until(() => s.share.state().devices[0]!.active === 0)
    expect((await s.chat()).status, 'and then it works again').toBe(200)
  })

  it('locks out the old key at once when there is a new one', async () => {
    const s = await setUp({ slow: 3000 }), running = await s.chat(), rest = running.text().then(() => 'whole', () => 'cut off')
    await s.share.newKey()
    expect(await rest).toBe('cut off')
    const next = await s.share.key()
    expect([next === s.key, (await s.ask('/v1/models')).status, (await s.ask('/v1/models', {}, next)).status]).toEqual([false, 401, 200])
  })

  it('loads the model for another device, but not when the user stopped it, and says so without details', async () => {
    const s = await setUp()
    await s.strata.dispose()
    const again = new Strata(s.kit.root, fetch, { ...s.kit.options, releases: s.kit.releases })
    open.push(() => again.dispose())
    connectStrata(again, s.app.connections, s.app.gateway)
    expect((await s.ask('/v1/models')).status, 'the list needs no loaded model').toBe(200)
    expect(again.state().phase).toBe('asleep')
    expect(await (await s.chat()).text()).toContain('Hello from 1.0.0')
    await again.stop()
    const r = await s.chat()
    expect([r.status, ((await r.json()) as any).error.message]).toEqual([503, 'The model is not running on that device.'])
    expect(again.state().phase).toBe('stopped')
  })

  it('gives a sign of life while the model loads, so a tunnel does not give up, and still says what went wrong', async () => {
    const s = await setUp({}, { aliveMs: 50 })
    await s.strata.dispose()
    const again = new Strata(s.kit.root, fetch, { ...s.kit.options, releases: s.kit.releases })
    open.push(() => again.dispose())
    connectStrata(again, s.app.connections, s.app.gateway)
    s.kit.mode({ loads: 1500 })
    const other = makeApp(); open.push(() => other.close())
    const ref = await other.connect(`${s.base}/v1`, 'fake-qwen', 'custom', s.key), began = Date.now(), r = await s.chat()
    expect(Date.now() - began, 'the answer begins before the model is loaded').toBeLessThan(1000)
    const text = await r.text()
    expect(text.startsWith(': waiting')).toBe(true)
    expect(text.slice(text.indexOf('data:')), 'nothing gets in between the parts of an answer').not.toContain('waiting')
    expect(text).toContain('Hello from 1.0.0')
    // A whole answer in one piece cannot have this.
    const whole = await s.chat({ stream: false })
    expect([whole.headers.get('content-type'), (await whole.text()).includes('waiting')]).toEqual(['application/json', false])
    // It fails after the first sign of life.
    await again.dispose()
    const broken = new Strata(s.kit.root, fetch, { ...s.kit.options, releases: s.kit.releases, startMs: 400 })
    open.push(() => broken.dispose())
    connectStrata(broken, s.app.connections, s.app.gateway)
    s.kit.mode({ loads: 3000 })
    const said = await (async () => { for await (const _ of other.gateway.stream({ modelRef: ref, system: '', turns: [{ role: 'user', text: 'Hi', images: [] }], tools: [] }, AbortSignal.timeout(15_000))) { /* No answer comes. */ } return '' })().catch((e) => `${e.message} ${e.detail}`)
    expect(said).toMatch(/could not answer|not running/)
    expect(said, 'it is the own server, not a provider').not.toContain('provider')
  }, 30_000)

  it('ends the work of the model when the device goes away', async () => {
    const s = await setUp({ slow: 5000 }), stop = new AbortController(), r = await s.chat({}, s.key, stop.signal)
    expect(s.share.state().devices[0]!.active).toBe(1)
    const read = r.text().catch(() => {})
    stop.abort()
    await read
    await until(() => s.share.state().devices[0]!.active === 0)
  })

  it('follows a changed address, waits for a network that is gone, and stays on after a restart', async () => {
    const s = await setUp()
    s.networks[0]!.address = '127.0.0.2'
    await until(() => s.share.state().address === `http://127.0.0.2:${s.port}/v1`)
    expect(s.share.state().text).toContain('address of this device changed')
    expect(await s.ask('/v1/models').then(() => true, () => false), 'the old address is closed').toBe(false)
    const [home] = s.networks.splice(0)
    await until(() => s.share.state().status === 'waiting')
    expect(s.share.state().address).toBeNull()
    s.networks.push({ ...home!, address: '127.0.0.1' })
    await until(() => s.share.state().status === 'on')
    await s.share.dispose()
    const next = s.make()
    await next.begin()
    expect((await s.ask('/v1/models')).status, 'the same key and port').toBe(200)
    await next.turnOff()
    expect(await s.ask('/v1/models').then(() => true, () => false)).toBe(false)
    await next.dispose()
    const last = s.make()
    await last.begin()
    expect(last.state().status).toBe('off')
  })

  it('says when the port is taken, and finds another one', async () => {
    const s = await setUp()
    await s.share.turnOff()
    const other = createServer()
    await new Promise<void>((r) => other.listen(s.port, '127.0.0.1', r))
    open.push(() => new Promise((r) => other.close(r)))
    await s.share.turnOn('Home')
    expect(s.share.state()).toMatchObject({ status: 'failed', address: null, text: expect.stringContaining('used by another program') })
    await s.share.otherPort()
    expect(s.share.state().status).toBe('on')
    expect(s.share.state().port).not.toBe(s.port)
  })

  it('uses the port and the key that the user chose, and refuses a key that is easy to guess', async () => {
    const s = await setUp(), port = await freePort(), own = 'My-own_Key.2027!', at = (k: string) => fetch(`http://127.0.0.1:${port}/v1/models`, { headers: { authorization: `Bearer ${k}` } }).then((r) => r.status, () => 0)
    await s.share.setPort(port)
    expect(s.share.state()).toMatchObject({ status: 'on', port, address: `http://127.0.0.1:${port}/v1` })
    expect([await at(s.key), await s.ask('/v1/models').then(() => true, () => false)]).toEqual([200, false])
    for (const [bad, why] of [['', 'too short'], ['short', 'too short'], ['has a space in it 123', 'no spaces'], ['schlüssel-schlüssel', 'without accents'], ['x'.repeat(30), 'easy to guess'], ['ab1'.repeat(80), 'too long']] as const) await expect(s.share.newKey(bad), bad).rejects.toThrow(why)
    expect(await at(s.key), 'a refused key changes nothing').toBe(200)
    await s.share.newKey(own)
    expect([await s.share.key(), await at(s.key), await at(own)]).toEqual([own, 401, 200])
    // Both can be chosen before sharing is turned on, and stay.
    await s.share.turnOff()
    await s.share.setPort(s.port)
    await s.share.turnOn('Home')
    expect([s.share.state().port, (await s.ask('/v1/models', {}, own)).status]).toEqual([s.port, 200])
    expect(readFileSync(path.join(s.app.dir, 'keys.json'), 'utf8')).not.toContain(own)
  })

  it('keeps the device awake only while it shares and the user wants that', async () => {
    const s = await setUp()
    s.share.choose({ keepAwake: true })
    await s.share.turnOff()
    expect(s.awake).toEqual([false, true, false])
  })

  it('passes the check that is run from another device, which never shows the key', async () => {
    const s = await setUp(), check = async (key: string) => {
      const child = spawn(process.execPath, ['scripts/share-check.mjs', `${s.base}/v1`], { stdio: ['pipe', 'pipe', 'pipe'] })
      let out = ''
      for (const from of [child.stdout, child.stderr]) from.on('data', (d) => { out += d })
      child.stdin.end(`${key}\n`)
      return { code: await new Promise((r) => child.once('close', r)), out }
    }
    const good = await check(s.key)
    expect([good.code, good.out.includes('All checks are right.'), good.out.includes('WRONG'), good.out.includes(s.key)], good.out).toEqual([0, true, false, false])
    expect((await check('not-the-key')).out).toContain('does not accept this key')
  }, 60_000)

  it('writes the key nowhere in plain text', async () => {
    const s = await setUp()
    await (await s.chat()).text()
    for (const dir of [s.app.dir, s.kit.root]) for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) expect(readFileSync(path.join(e.parentPath, e.name)).includes(s.key), e.name).toBe(false)
    expect(JSON.stringify(s.share.state())).not.toContain(s.key)
  })
})

it('offers only networks that are not the internet', () => {
  const a = (address: string, more = {}) => ({ address, family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null, ...more }) as never
  expect(readNetworks({ Ethernet: [a('192.168.1.5')], WLAN: [a('10.0.0.7')], Tailscale: [a('100.101.1.2')], Loopback: [a('127.0.0.1', { internal: true })], Modem: [a('100.70.1.2')], Direct: [a('84.12.3.4')], None: [a('169.254.7.7')], Six: [a('fd00::1', { family: 'IPv6' })] }))
    .toEqual([{ id: 'Ethernet', address: '192.168.1.5', encrypted: false }, { id: 'WLAN', address: '10.0.0.7', encrypted: false }, { id: 'Tailscale', address: '100.101.1.2', encrypted: true }])
})
