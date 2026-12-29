import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Db, MIGRATIONS } from '../src/main/db'
import { ModelFacts } from '../src/main/facts'
import { builtInPrice, estimateCost } from '../src/main/prices'
import { schemas } from '../src/shared/ipc'
import { KEY, startFake, type Fake } from './fake-server'
import { makeApp, type TestApp } from './setup'

let fake: Fake, app: TestApp
beforeAll(async () => { fake = await startFake() })
afterAll(() => fake.close())
beforeEach(() => { fake.seen.length = 0; app = makeApp() })
afterEach(() => app.close())

describe('connections', () => {
  it('stores what the server reports and leaves the rest unknown', async () => {
    await app.connect(`${fake.url}/v1`, 'text-only')
    const [a, b, ...none] = app.connections.models()
    expect(a).toMatchObject({ name: 'small-model', contextSize: 8192, tools: 'yes', images: 'yes', reasoning: 'yes', priceIn: null })
    expect(b).toMatchObject({ name: 'text-only', contextSize: null, tools: 'unknown', images: 'no' })
    expect(none).toEqual([])
  })
  it('reads the Anthropic, Gemini and OpenRouter model lists', async () => {
    await app.connect(fake.url, 'claude-opus-5-6', 'anthropic', KEY)
    await app.connect(`${fake.url}/openai`, 'gemini-test', 'gemini', KEY)
    await app.connect(`${fake.url}/v1`, 'text-only', 'openrouter', KEY)
    const by = (id: string) => app.connections.models().filter((m) => m.modelId === id)
    expect(by('claude-opus-5-6')[0]).toMatchObject({ images: 'yes', reasoning: 'yes', contextSize: 1000000, maxOutput: 128000 })
    expect(by('gemini-test')[0]).toMatchObject({ name: 'Gemini Test', contextSize: 1000, reasoning: 'yes' })
    expect(by('small-model.gguf')[0]).toMatchObject({ priceIn: 1, priceOut: 2, priceSource: 'provider' })
  })
  it('gives clear test results', async () => {
    const test = async (baseUrl: string) => app.connections.test((await app.connections.save({ name: 'x', type: 'custom', baseUrl })).id)
    expect(await test(`${fake.url}/v1`)).toMatchObject({ ok: true, modelCount: 2 })
    expect((await test('http://127.0.0.1:9/v1')).message).toMatch(/could not be reached/)
    expect((await test(`${fake.url}/html`)).message).toMatch(/did not return a model list/)
    expect((await test(`${fake.url}/redirect/v1`)).ok).toBe(false)
  })
  it('rejects unsafe addresses', async () => {
    const save = (baseUrl: string, type: 'custom' | 'openai' = 'custom') => app.connections.save({ name: 'x', type, baseUrl })
    await expect(save('http://api.openai.com/v1', 'openai')).rejects.toThrow(/https/)
    await expect(save('file:///c:/x')).rejects.toThrow(/http/)
    await expect(save('http://user:pass@host/v1')).rejects.toThrow(/API key field/)
    await expect(save('nonsense')).rejects.toThrow(/not valid/)
  })
  it('does not send a saved key to a new server', async () => {
    const c = await app.connections.save({ name: 'x', type: 'custom', baseUrl: `${fake.url}/v1`, apiKey: KEY })
    await expect(app.connections.save({ ...c, baseUrl: 'http://other.test/v1' })).rejects.toThrow(/enter the API key again/)
    expect(app.connections.list()[0]!.baseUrl).toBe(`${fake.url}/v1`)
    await app.connections.save({ ...c, name: 'renamed', baseUrl: `${fake.url}/v2` })
    expect(app.connections.list()[0]).toMatchObject({ name: 'renamed', hasKey: true })
  })
  it('removes the key with the connection, and keeps user edits on refresh', async () => {
    const ref = await app.connect(`${fake.url}/v1`, 'text-only', 'custom', KEY)
    app.connections.updateModel({ id: ref, tools: 'yes', images: 'yes', reasoning: 'no', contextSize: 4096, priceIn: 1, priceOut: 3 })
    const id = app.connections.list()[0]!.id
    await app.connections.refreshModels(id)
    expect(app.connections.model(ref)).toMatchObject({ tools: 'yes', images: 'yes', contextSize: 4096, priceIn: 1, priceSource: 'user' })
    expect(readFileSync(path.join(app.dir, 'keys.json'), 'utf8')).not.toContain(KEY)
    app.connections.remove(id)
    expect(readFileSync(path.join(app.dir, 'keys.json'), 'utf8')).toBe('{}')
    expect(app.connections.models()).toEqual([])
  })
  it('checks what a model supports', async () => {
    const ref = await app.connect(`${fake.url}/v1`, 'text-only')
    const { model, notes } = await app.gateway.check(ref)
    expect(model).toMatchObject({ streaming: 'yes', images: 'yes' })
    expect(notes.join(' ')).toMatch(/Streaming works/)
  })
})

describe('a connection that moves', () => {
  it('forgets the models of the old server', async () => {
    await app.connect(`${fake.url}/v1`, 'text-only')
    await app.connections.save({ ...app.connections.list()[0]!, baseUrl: 'http://other.test/v1' })
    expect(app.connections.models()).toEqual([])
  })
})

describe('prices and abilities from models.dev', () => {
  const list = {
    google: { models: {
      'gemini-3.8-flash': { tool_call: true, reasoning: true, modalities: { input: ['text', 'image'] }, limit: { context: 1048576, output: 65536 }, cost: { input: 1.5, output: 7.5 } },
      'gemini-odd': { tool_call: 'maybe', modalities: 'text', limit: null, cost: { input: -1, output: 'free' } }, 'gemini-gone': { tool_call: false, modalities: { input: ['text'] }, status: 'deprecated', cost: { input: 1, output: 2 } }
    } },
    deepseek: { models: { 'deepseek-flash': { cost: { input: 0.15, output: 0.6 } } } }
  }
  const names = (models: string[]) => ({ models: models.map((m) => ({ name: `models/${m}`, supportedGenerationMethods: ['generateContent'] })) })
  /** Stands in for Google, DeepSeek and models.dev. Anything else is an error. */
  function web(facts: () => Response) {
    const asked: { url: string; init: RequestInit | undefined }[] = []
    const answer = (async (u: string | URL, init?: RequestInit) => {
      asked.push({ url: String(u), init })
      if (String(u) === 'https://models.dev/api.json') return facts()
      if (String(u).startsWith('https://generativelanguage.googleapis.com/')) return Response.json(names(['gemini-3.8-flash', 'gemini-odd', 'gemini-gone', 'gemini-new']))
      if (String(u).startsWith('https://api.deepseek.com/')) return Response.json({ data: [{ id: 'deepseek-flash' }] })
      throw new Error(`unexpected ${u}`)
    }) as typeof fetch
    return { asked, app: makeApp({ fetch: answer }) }
  }
  const google = (a: TestApp) => a.connections.save({ name: 'G', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: KEY })
  const get = (a: TestApp, id: string) => a.connections.models().find((m) => m.modelId === id)!

  it('fills in what the provider does not say, and sends nothing about the user', async () => {
    const w = web(() => Response.json(list)), c = await google(w.app)
    expect((await w.app.connections.refreshModels(c.id)).message).toBe('Found 4 models.')
    expect(get(w.app, 'gemini-3.8-flash')).toMatchObject({ tools: 'yes', images: 'yes', reasoning: 'yes', contextSize: 1048576, priceIn: 1.5, priceOut: 7.5, priceSource: 'models.dev' })
    expect(get(w.app, 'gemini-odd')).toMatchObject({ tools: 'unknown', images: 'unknown', priceIn: null, priceOut: null })
    expect(get(w.app, 'gemini-gone')).toMatchObject({ tools: 'no', images: 'no', hidden: 'old' })
    expect(get(w.app, 'gemini-new')).toMatchObject({ tools: 'unknown', priceIn: null, hidden: null })
    await w.app.connections.refreshModels(c.id)
    const facts = w.asked.filter((a) => a.url.includes('models.dev'))
    expect(facts, 'kept for an hour').toHaveLength(1)
    expect(JSON.stringify(facts)).not.toContain(KEY)
    expect(facts[0]!.init?.headers).toBeUndefined()
    await w.app.close()
  })

  it('keeps what the user entered, and works without models.dev', async () => {
    let up = true
    const w = web(() => (up ? Response.json(list) : new Response('no', { status: 503 }))), c = await google(w.app)
    up = false
    expect((await w.app.connections.refreshModels(c.id)).message).toContain('could not be loaded from models.dev')
    const m = get(w.app, 'gemini-3.8-flash')
    expect(m.tools).toBe('unknown')
    w.app.connections.updateModel({ id: m.id, tools: 'no', images: 'unknown', reasoning: 'unknown', contextSize: 5000, priceIn: 9, priceOut: 9 })
    up = true
    await w.app.connections.refreshModels(c.id)
    expect(get(w.app, 'gemini-3.8-flash')).toMatchObject({ tools: 'no', contextSize: 5000, priceIn: 9, priceSource: 'user' })
    await w.app.close()
  })

  it('uses the higher DeepSeek price, so a limit is never passed at busy hours', async () => {
    const w = web(() => Response.json(list)), c = await w.app.connections.save({ name: 'D', type: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: KEY })
    await w.app.connections.refreshModels(c.id)
    expect(get(w.app, 'deepseek-flash')).toMatchObject({ priceIn: 0.3, priceOut: 1.2, priceSource: 'built-in' })
    await w.app.close()
  })

  it('does not ask models.dev for a local server', async () => {
    const asked: string[] = [], a = makeApp({ fetch: ((u: string, i?: RequestInit) => { asked.push(String(u)); return fetch(u, i) }) as typeof fetch })
    await a.connect(`${fake.url}/v1`, 'text-only')
    expect(asked.join()).not.toContain('models.dev')
    await a.close()
  })

  it('tries again after a failure', async () => {
    let n = 0
    const f = new ModelFacts((async () => { if (!n++) throw new Error('offline'); return Response.json(list) }) as typeof fetch)
    await expect(f.of('google')).rejects.toThrow('offline')
    expect((await f.of('google')).size).toBe(3)
  })
})

describe('prices', () => {
  it('estimates only when everything is known', () => {
    expect(estimateCost({ input: 1_000_000, output: 100_000 }, 4, 20)).toBeCloseTo(6)
    expect(estimateCost({ input: 1, output: 1 }, null, 20)).toBeNull()
    expect(estimateCost({ input: null, output: 1 }, 4, 20)).toBeNull()
    expect(builtInPrice('https://api.anthropic.com', 'claude-opus-5-6')).toEqual([4, 20])
    expect(builtInPrice('https://proxy.test', 'claude-opus-5-6')).toBeNull()
  })
})

describe('database', () => {
  const add = 'CREATE TABLE extra (x TEXT) STRICT;'
  it('upgrades with a backup, undoes a failed upgrade, and refuses newer data', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'zorqel-db-')), file = path.join(dir, 'z.db')
    let db = new Db(file)
    db.run("INSERT INTO settings VALUES ('a', 'b')"); db.close()
    expect(() => new Db(file, [...MIGRATIONS, `${add} BROKEN SQL;`])).toThrow()
    db = new Db(file)
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'extra'")).toBeUndefined()
    db.close()
    db = new Db(file, [...MIGRATIONS, add])
    expect(db.get('SELECT value FROM settings')).toMatchObject({ value: 'b' })
    db.close()
    expect(existsSync(`${file}.before-v${MIGRATIONS.length + 1}`)).toBe(true)
    expect(() => new Db(file)).toThrow(/newer version/)
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('messages from the interface', () => {
  it('rejects anything unexpected', () => {
    const bad: [keyof typeof schemas, unknown][] = [
      ['chats.remove', { $ne: 1 }], ['chats.send', { chatId: 'a' }], ['connections.save', { name: 'x', type: 'evil', baseUrl: 'http://x' }],
      ['approvals.reply', { id: 'a', decision: 'chat' }], ['settings.get', 'x'], ['preview.create', { kind: 'js', source: '' }]
    ]
    for (const [channel, payload] of bad) expect(schemas[channel].safeParse(payload).success, channel).toBe(false)
  })
})
