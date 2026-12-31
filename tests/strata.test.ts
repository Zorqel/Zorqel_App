import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BUILT_IN } from '../src/main/connections'
import { servedContext } from '../src/main/served'
import { connectStrata } from '../src/main/strata/connect'
import { download } from '../src/main/strata/download'
import { judge, nvidiaDriver, readCards, readHardware } from '../src/main/strata/hardware'
import { readFeed } from '../src/main/strata/release'
import { profile, Strata, type StrataOptions, type StrataState } from '../src/main/strata/strata'
import { makeApp, type TestApp } from './setup'
import { CARD, strataKit } from './strata-kit'

// The engine that Zorqel installs and runs itself, with a fake one in its place.
const open: (() => Promise<void>)[] = []
afterEach(async () => { for (const c of open.splice(0).reverse()) await c() })

async function setUp(versions = ['1.0.0'], offered = versions, more: StrataOptions = {}) {
  const kit = await strataKit(versions), app: TestApp = makeApp(), all: Strata[] = [], seen: StrataState[] = []
  const make = (names = offered, extra: StrataOptions = {}) => {
    const s = new Strata(kit.root, fetch, { ...kit.options, releases: names.map((n) => kit.releases.find((r) => r.version === n)!), ...more, ...extra })
    connectStrata(s, app.connections, app.gateway)
    s.onChange = (x) => seen.push(x)
    all.push(s)
    return s
  }
  open.push(async () => { for (const s of all) await s.dispose(); await app.close(); await kit.close(); rmSync(kit.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })
  const model = () => app.connections.models().find((m) => m.connectionId === BUILT_IN)
  const ask = async () => { let text = ''; for await (const e of app.gateway.stream({ modelRef: model()!.id, system: '', turns: [{ role: 'user', text: 'Hi', images: [] }], tools: [], thinkTokens: 500 }, AbortSignal.timeout(10_000))) if (e.type === 'text') text += e.text; return text }
  const answers = async (url: string) => fetch(url).then(() => true, () => false)
  return { kit, app, make, seen, model, ask, answers }
}
const filesIn = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))

describe('installing', () => {
  it('installs, tests an answer and a tool call, and the model works through the gateway with its real context', async () => {
    process.env.ZORQEL_SECRET_FOR_TEST = 'private'; process.env.STRATA_HOME = 'C:\\the-users-own'
    const { kit, app, make, seen, model, ask } = await setUp(), s = make()
    try { await s.install(kit.files) } finally { delete process.env.ZORQEL_SECRET_FOR_TEST; delete process.env.STRATA_HOME }
    expect(s.state()).toMatchObject({ phase: 'ready', version: '1.0.0', previous: null, lowered: false })
    expect(seen.some((x) => x.phase === 'installing' && x.total > 0 && x.done === x.total)).toBe(true)
    expect(model()).toMatchObject({ own: true, tools: 'yes', images: 'no', contextSize: 131_072, contextLive: true })
    expect(await ask()).toBe('Hello from 1.0.0')
    expect(kit.last()).toMatchObject({ reasoning_budget_tokens: 500 })
    expect(kit.last()).not.toHaveProperty('return_progress')
    // The rules that Step 1 proved.
    const [start] = kit.starts()
    expect(start.args).toEqual(expect.arrayContaining(['--host', '127.0.0.1', '--offline']))
    expect(start.profile).toMatchObject({ conversation_spill_persist: false, tool_call_recovery: false, tool_markup_retry: false, open_browser: false, host: '127.0.0.1' })
    const env = JSON.parse(readFileSync(path.join(kit.root, '1.0.0/install/env.json'), 'utf8'))
    expect(env).toMatchObject({ STRATA_NO_AUTO_UPDATE: '1', STRATA_UPDATE_CHECK: '0', STRATA_KEEP_LEFTOVERS: '1', STRATA_EXIT_WITH_PARENT: '1' })
    expect([env.ZORQEL_SECRET_FOR_TEST, env.STRATA_HOME]).toEqual([undefined, undefined])
    for (const k of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'STRATA_COMPONENTS_DIR', 'STRATA_DATA_DIR']) expect(env[k], k).toContain(kit.root)
    // The key is nowhere on the disk and in no log, also when the engine prints it.
    const key = s.address()!.apiKey
    expect(key.length).toBeGreaterThan(40)
    for (const f of [...filesIn(kit.root), ...filesIn(app.dir)]) expect(readFileSync(f).includes(key), f).toBe(false)
    expect(s.lines().join()).toContain('using the key [key]')
    expect(readdirSync(path.join(kit.root, '1.0.0/feed')).sort(), 'the packages are gone').toEqual(['strata-feed.json', 'strata-feed.json.sig'])
  })

  it('refuses a changed package, a changed list and a wrong signature, and runs nothing of it', async () => {
    const { kit, make } = await setUp(), s = make(), at = (n: string) => `/1.0.0/${n}`, good = new Map(kit.served)
    const bad = Buffer.from(good.get(at('q4-lite-hip.tar.gz'))!); bad[1000]! ^= 1
    kit.served.set(at('q4-lite-hip.tar.gz'), bad)
    await expect(s.install(kit.files)).rejects.toThrow('not the official file')
    expect(filesIn(kit.root).filter((f) => f.includes('q4-lite'))).toEqual([])
    kit.served.set(at('q4-lite-hip.tar.gz'), good.get(at('q4-lite-hip.tar.gz'))!)
    const list = good.get(at('strata-feed.json'))!
    kit.served.set(at('strata-feed.json'), Buffer.concat([list, Buffer.from(' ')]))
    await expect(s.install(kit.files)).rejects.toThrow('checksum')
    const signature = JSON.parse(good.get(at('strata-feed.json.sig'))!.toString()), changed = Buffer.from(signature.value, 'base64'); changed[0]! ^= 1
    for (const v of [{ ...signature, value: changed.toString('base64') }, { ...signature, key_id: '0000000000000000' }, {}]) expect(() => readFeed(kit.releases[0]!, list, JSON.stringify(v))).toThrow('signature')
    expect(kit.starts()).toEqual([])
    expect(s.state()).toMatchObject({ phase: 'failed', version: null })
  })

  it('goes on after a lost connection, and after it was stopped and Zorqel was closed', async () => {
    const { kit, make } = await setUp()
    kit.net.cutAfter = 120_000
    const first = make(), work = first.install(kit.files).catch((e: Error) => e.message)
    // Stopped in the middle of the large package.
    const part = path.join(kit.root, '1.0.0/feed/q4-lite-hip.tar.gz.part')
    for (let i = 0; i < 1000 && !(existsSync(part) && statSync(part).size > 0); i++) await new Promise((r) => setTimeout(r, 2))
    await first.stop()
    expect(await work).toContain('Stopped')
    const have = statSync(part).size
    expect(have).toBeGreaterThan(0)
    kit.asked.length = 0
    const second = make()
    expect(second.state().phase).toBe('none')
    await second.install(kit.files)
    expect(second.state().phase).toBe('ready')
    expect(kit.asked.filter((a) => a.url.includes('q4-lite'))[0]!.range).toBe(`bytes=${have}-`)
    expect(kit.asked.some((a) => a.url.includes('control')), 'a finished file is not downloaded again').toBe(false)
  })

  it('says what is wrong with the disk, the model files and the PC, before anything is downloaded', async () => {
    const { kit, make } = await setUp()
    await expect(make(['1.0.0'], { hardware: async () => ({ ...CARD, free: 1024 ** 3 }) }).install(kit.files)).rejects.toThrow('not enough space')
    await expect(make(['1.0.0'], { hardware: async () => ({ ...CARD, cards: [] }) }).install(kit.files)).rejects.toThrow('no graphics card')
    await expect(make().install(path.join(kit.dir, 'elsewhere'))).rejects.toThrow('missing')
    writeFileSync(path.join(kit.files, 'model.gguf'), 'GG')
    await expect(make().install(kit.files)).rejects.toThrow('not complete')
    expect(kit.asked).toEqual([])
  })

  it('keeps what it has when the disk becomes full', async () => {
    const { kit } = await setUp(), target = path.join(kit.dir, 'file'), data = Buffer.alloc(1000, 1)
    const full = (async () => new Response(new ReadableStream({ start: (c) => { c.enqueue(data.subarray(0, 400)) }, pull: (c) => { c.error(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })) } }))) as typeof fetch
    await expect(download(full, { name: 'The engine', url: 'http://x', size: 1000, sha256: 'x' }, target)).rejects.toThrow('not enough space on the disk')
    expect(statSync(`${target}.part`).size).toBe(400)
  })

  it('reports why Strata could not prepare the model, and can be stopped there', async () => {
    const { kit, make } = await setUp(), s = make()
    kit.mode({ setup: 'fails' })
    await expect(s.install(kit.files)).rejects.toThrow('no space left')
    kit.mode({ setup: 'hangs' })
    const work = s.install(kit.files).catch((e: Error) => e.message)
    for (let i = 0; i < 500 && s.state().text !== 'Preparing the model'; i++) await new Promise((r) => setTimeout(r, 10))
    await new Promise((r) => setTimeout(r, 200))
    await s.stop()
    expect(await work).toContain('Stopped')
    expect(s.address()).toBeNull()
  })

  it('does not count as installed when a tool call does not work', async () => {
    const { kit, make, answers } = await setUp(), s = make()
    kit.mode({ noTools: true })
    await expect(s.install(kit.files)).rejects.toThrow('tool call did not work')
    expect(s.state()).toMatchObject({ phase: 'failed', version: null })
    const port = kit.starts()[0].args[kit.starts()[0].args.indexOf('--port') + 1]
    expect(await answers(`http://127.0.0.1:${port}/`)).toBe(false)
    kit.mode()
    kit.asked.length = 0
    await s.install(kit.files)
    expect(kit.asked.map((a) => a.url), 'the packages were kept for the next try').toEqual(['/1.0.0/strata-feed.json', '/1.0.0/strata-feed.json.sig'])
  })
})

describe('running', () => {
  it('stops and starts with a new key and port, keeps what the user set, and says when it does not run', async () => {
    const { kit, app, make, model, ask, answers } = await setUp(), s = make()
    await s.install(kit.files)
    const first = s.address()!, id = model()!.id
    app.connections.rename({ id, alias: 'My model' })
    await s.stop()
    expect([s.state().phase, s.address(), await answers(first.baseUrl)]).toEqual(['stopped', null, false])
    await expect(ask()).rejects.toThrow('not running')
    await s.start()
    expect(model()).toMatchObject({ id, name: 'My model' })
    expect(s.address()!.apiKey).not.toBe(first.apiKey)
    expect(await ask()).toBe('Hello from 1.0.0')
    await s.restart()
    expect(s.state().phase).toBe('ready')
    // Known again after Zorqel was closed.
    await s.dispose()
    const next = make()
    expect(next.state()).toMatchObject({ phase: 'stopped', version: '1.0.0' })
    await next.start()
    expect(await ask()).toBe('Hello from 1.0.0')
  })

  it('notices a crash, and starts again when asked', async () => {
    const { kit, make, ask } = await setUp(), s = make()
    await s.install(kit.files)
    const { baseUrl, apiKey } = s.address()!
    await fetch(`${baseUrl.replace('/v1', '')}/crash`, { headers: { authorization: `Bearer ${apiKey}` } }).catch(() => {})
    for (let i = 0; i < 200 && s.state().phase === 'ready'; i++) await new Promise((r) => setTimeout(r, 10))
    expect(s.state()).toMatchObject({ phase: 'failed', text: expect.stringContaining('unexpectedly') })
    expect(s.address()).toBeNull()
    await s.start()
    expect(await ask()).toBe('Hello from 1.0.0')
  })

  it('lowers the settings when memory runs out, and remembers what worked', async () => {
    const { kit, make, model } = await setUp(), s = make()
    kit.mode({ maxContext: 65_536 })
    await s.install(kit.files)
    expect(s.state()).toMatchObject({ phase: 'ready', lowered: true })
    expect(model()!.contextSize).toBe(65_536)
    expect(kit.starts().map((x) => x.profile.args[x.profile.args.indexOf('--max-context') + 1])).toEqual(['131072', '131072', '65536'])
    await s.restart()
    expect(kit.starts()).toHaveLength(4)
    kit.mode({ maxContext: 1 })
    await expect(s.restart()).rejects.toThrow('also with the lowest settings')
    expect(s.state().phase).toBe('failed')
  })

  it('does not use an engine that answers without the key', async () => {
    const { kit, make, answers } = await setUp(), s = make()
    kit.mode({ open: true })
    await expect(s.install(kit.files)).rejects.toThrow('did not answer as it should')
    const { args } = kit.starts()[0]
    expect(await answers(`http://127.0.0.1:${args[args.indexOf('--port') + 1]}/`)).toBe(false)
  })

  it('does one thing at a time, and never starts what is not installed', async () => {
    const { kit, make } = await setUp(), s = make()
    await expect(s.start()).rejects.toThrow('not installed')
    const work = s.install(kit.files)
    await expect(s.remove()).rejects.toThrow('busy')
    await work
  })
})

describe('versions', () => {
  it('keeps the version before and goes back to it', async () => {
    const { kit, make, ask } = await setUp(['1.0.0', '1.1.0'])
    const old = make(['1.0.0'])
    await old.install(kit.files)
    await old.dispose()
    const s = make(['1.1.0', '1.0.0'])
    expect(s.state()).toMatchObject({ phase: 'stopped', version: '1.0.0', previous: null })
    await s.install(kit.files)
    expect([await ask(), s.state().previous]).toEqual(['Hello from 1.1.0', '1.0.0'])
    await s.back()
    expect(s.state()).toMatchObject({ phase: 'ready', version: '1.0.0', previous: '1.1.0' })
    expect(await ask()).toBe('Hello from 1.0.0')
  })

  it('goes on with the old version when the new one fails', async () => {
    const { kit, make, ask } = await setUp(['1.0.0', '1.1.0'])
    const old = make(['1.0.0'])
    await old.install(kit.files)
    await old.dispose()
    const s = make(['1.1.0', '1.0.0'])
    await s.start()
    kit.mode({ broken: '1.1.0' })
    await expect(s.install(kit.files)).rejects.toThrow('cannot load')
    expect(s.state()).toMatchObject({ phase: 'ready', version: '1.0.0', previous: null })
    expect(await ask()).toBe('Hello from 1.0.0')
    await expect(s.back()).rejects.toThrow('no earlier version')
  })

  it('removes the engine with everything it wrote, and leaves the model files', async () => {
    const { kit, make, model } = await setUp(), s = make()
    await s.install(kit.files)
    // A folder that is not Zorqel's stays.
    mkdirSync(path.join(kit.root, 'other'))
    await s.remove()
    expect([s.state().phase, existsSync(path.join(kit.root, '1.0.0')), existsSync(path.join(kit.root, 'other')), existsSync(path.join(kit.files, 'model.gguf')), model()]).toEqual(['none', false, true, true, undefined])
  })
})

describe('the PC', () => {
  const card = (name: string, gb: number, driver = '32.0.15.8088') => ({ name, vendor: /RTX|GTX/.test(name) ? 'nvidia' as const : /Arc/.test(name) ? 'other' as const : 'amd' as const, memory: gb * 1024 ** 3, driver })
  const say = (cards: ReturnType<typeof card>[], memory = 32) => judge({ cards, memory: memory * 1024 ** 3, free: 1e12 }, 32e9, 4e9)

  it('reads the cards from Windows', async () => {
    const text = 'HKEY_LOCAL_MACHINE\\SYSTEM\\Class\\{x}\\0000\r\n    DriverDesc    REG_SZ    AMD Radeon RX 7800 XT\r\n    DriverVersion    REG_SZ    32.0.32031.5009\r\n    MatchingDeviceId    REG_SZ    PCI\\VEN_1002&DEV_747E\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x3ff000000\r\n\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\Class\\{x}\\0000\\UMD\r\n    DriverDesc    REG_SZ    no card\r\n\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\Class\\{x}\\0001\r\n    DriverDesc    REG_SZ    NVIDIA GeForce RTX 3060\r\n    MatchingDeviceId    REG_SZ    PCI\\VEN_10DE&DEV_2503\r\n'
    expect(readCards(text)).toEqual([{ name: 'AMD Radeon RX 7800 XT', vendor: 'amd', memory: 0x3ff000000, driver: '32.0.32031.5009' }, { name: 'NVIDIA GeForce RTX 3060', vendor: 'nvidia', memory: 0, driver: '' }])
    expect(nvidiaDriver('32.0.15.8088')).toBe(580.88)
    const here = await readHardware(path.join(process.cwd(), 'not/there/yet'))
    expect(here.memory).toBeGreaterThan(0)
    expect(here.free).toBeGreaterThan(0)
  })

  it('judges honestly, and calls only the tested card tested', () => {
    expect(judge(CARD, 32e9, 4e9)).toMatchObject({ level: 'well', tested: true, use: { backend: 'hip', variant: '' } })
    expect(say([card('AMD Radeon RX 9070 XT', 16)])).toMatchObject({ level: 'well', tested: false })
    expect(say([card('AMD Radeon RX 6600', 8)])).toMatchObject({ level: 'slow', tested: false })
    expect(say([card('AMD Radeon RX 7900 XTX', 24)], 8)).toMatchObject({ level: 'too_big' })
    expect(say([card('AMD Radeon RX 580', 8)])).toMatchObject({ level: 'unsupported', use: null })
    expect(say([card('Intel Arc B580', 12)])).toMatchObject({ level: 'unsupported' })
    expect(say([card('NVIDIA GeForce RTX 4080', 16)])).toMatchObject({ use: { variant: 'cuda13' } })
    expect(say([card('NVIDIA GeForce GTX 1080 Ti', 11)])).toMatchObject({ use: { variant: 'cuda12' } })
    expect(say([card('NVIDIA GeForce RTX 4080', 16, '32.0.15.6000')])).toMatchObject({ level: 'unsupported', reason: expect.stringContaining('too old') })
    expect(say([card('Intel Arc A380', 6), card('AMD Radeon RX 7800 XT', 16)]).card!.name, 'the card that can do it').toContain('7800')
    expect(judge({ ...CARD, free: 1e9 }, 32e9, 4e9)).toMatchObject({ level: 'too_big', reason: expect.stringContaining('disk') })
  })
})

it('tells Strata from llama.cpp, and never writes the key into the settings', async () => {
  const kind = async (build_info: unknown) => (await servedContext({ baseUrl: 'http://pc:1/v1', apiKey: null, modelId: 'm' }, (async (u: string) => (String(u).includes('/props') ? Response.json({ build_info }) : new Response('', { status: 404 }))) as never)).kind
  expect([await kind('Strata 0.1.99'), await kind('b13710'), await kind(undefined)]).toEqual(['strata', 'llama', null])
  expect(profile({ api_key: 'secret', args: ['--kv', 'int8'], port: 1 }, { '--kv-resident': 8192 })).toEqual({ args: ['--kv', 'int8', '--kv-resident', '8192'], port: 1, host: '127.0.0.1', open_browser: false, conversation_spill_persist: false, tool_call_recovery: false, tool_markup_retry: false })
})
