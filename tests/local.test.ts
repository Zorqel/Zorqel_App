import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Brain } from '../src/main/brain/brain'
import { OpenCodeEngine } from '../src/main/brain/opencode'
import { Meter } from '../src/main/meter'
import { servedContext } from '../src/main/served'
import { BRAIN_DEFAULTS } from '../src/shared/brain'
import type { Step, ToolStep } from '../src/shared/types'
import { script, startFake, type Fake } from './fake-server'
import { testBox } from './box'
import { makeApp, type TestApp } from './setup'

// The user's own servers, also when they are reached through an internet address, and tool servers in Brain.
let fake: Fake, app: TestApp, brain: Brain, root: string, props = 0
const PUBLIC = 'https://llm.example.com/v1'
beforeAll(async () => {
  fake = await startFake()
  root = mkdtempSync(path.join(tmpdir(), 'zorqel-local-'))
  app = makeApp({ fetch: ((url: string, init: RequestInit) => {
    if (String(url).includes('/props') && props) return Promise.resolve(Response.json({ default_generation_settings: { n_ctx: props } }))
    return fetch(String(url).replace('https://llm.example.com', fake.url), init)
  }) as typeof fetch })
  brain = new Brain(app.db, app.connections, app.gateway, new OpenCodeEngine(path.resolve('vendor/opencode/opencode.exe'), path.join(app.dir, 'engine')), app.dir, (e) => { app.events.push(e) }, undefined, () => ({ ...BRAIN_DEFAULTS, askFirst: false, taskTokens: 2000, dayTokens: 2000 }), app.mcp, testBox(app.dir))
})
afterAll(async () => { await brain.dispose(); await app.close(); await fake.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) })

const connect = async (own?: boolean) => {
  const c = await app.connections.save({ name: `Server ${own}`, type: 'custom', baseUrl: PUBLIC, ...(own === undefined ? {} : { own }) })
  expect((await app.connections.refreshModels(c.id)).ok).toBe(true)
  return { c, ref: app.connections.models().find((m) => m.connectionId === c.id && m.modelId === 'small-model.gguf')!.id }
}
let n = 0
const project = (localOnly = false) => { const folder = path.join(root, `p${n++}`); mkdirSync(folder); return brain.addProject({ folder, localOnly }) }
const task = (id: string) => brain.tasks().find((t) => t.id === id)!
const tools = (id: string) => brain.steps(id).filter((s): s is Step & ToolStep => s.kind === 'tool')
const ended = async (id: string) => { await app.waitFor(() => !['running', 'waiting'].includes(task(id).state), 30_000); if (task(id).state === 'failed') throw new Error(JSON.stringify(brain.steps(id).at(-1))) }
const waiting = async (id: string) => { await app.waitFor(() => tools(id).some((t) => t.ask) || !brain.isRunning(), 30_000); return tools(id).find((t) => t.ask)! }

it('treats the user\'s own server as local, even with an internet address: no limit, no question, no cloud spending', async () => {
  const { ref } = await connect(true), p = project(true)
  expect(brain.check({ projectId: p.id, modelRef: ref }).consents).toEqual([])
  const steps = Array.from({ length: 24 }, (_, i) => ({ tool: 'glob', args: { pattern: `*.${i}` } }))
  const id = brain.start({ projectId: p.id, modelRef: ref, text: script(...steps, { text: 'Done.' }) }).id
  await ended(id)
  expect(task(id)).toMatchObject({ state: 'done', cloud: false, context: 120, usage: { input: 2500, cost: 0 } })
  expect(brain.panel(id).spend).toMatchObject({ task: { usd: 0, tokens: 0 }, day: { usd: 0, tokens: 0 } })
  expect(brain.panel(id).sources).toMatchObject([{ local: true }])
  expect(task(id).timing!.ms).toBeGreaterThan(0)
})

it('treats somebody else\'s server as cloud, and an address nobody explained too', async () => {
  const other = await connect(false), unknown = await connect()
  expect([other.c.own, unknown.c.own]).toEqual([false, false])
  expect(() => brain.check({ projectId: project(true).id, modelRef: other.ref })).toThrow('local only')
  const p = project()
  expect(brain.check({ projectId: p.id, modelRef: other.ref }).consents).toMatchObject([{ host: 'llm.example.com' }])
  brain.consent({ projectId: p.id, connectionId: other.c.id })
  const id = brain.start({ projectId: p.id, modelRef: other.ref, text: 'hello' }).id
  await app.waitFor(() => task(id).state === 'stopped' || task(id).state === 'done', 30_000)
  expect(JSON.stringify(brain.steps(id))).toContain('spending limit')
  const moved = await app.connections.save({ id: other.c.id, name: 'x', type: 'custom', baseUrl: 'https://elsewhere.example.com/v1' })
  expect(moved.own).toBe(false)
})

it('a built-in provider stays cloud, whatever the window says', async () => {
  const c = await app.connections.save({ name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', own: true, apiKey: 'test-key-1234567890abcdef' })
  expect(c.own).toBe(false)
})

it('reads the context size from the running server, and notices when it changes', async () => {
  const { ref } = await connect(true)
  let told = 0
  app.connections.onChange = () => { told++ }
  props = 131_072
  await app.connections.readContext(ref)
  expect(app.connections.model(ref)).toMatchObject({ contextSize: 131_072, contextLive: true })
  await app.connections.readContext(ref)
  expect(told).toBe(1)
  props = 32_768
  await app.connections.readContext(ref)
  expect(app.connections.model(ref).contextSize).toBe(32_768)
  expect(told).toBe(2)
  props = 0
})

it('understands what each kind of local server says', async () => {
  const ask = async (answers: Record<string, unknown>, id = 'm') => (await servedContext({ baseUrl: 'http://pc:1/v1', apiKey: null, modelId: id }, (async (url: string) => { const hit = Object.entries(answers).find(([k]) => String(url).startsWith(`http://pc:1${k}`)); return hit ? Response.json(hit[1]) : new Response('no', { status: 404 }) }) as never)).context
  expect(await ask({ '/props?model=m&autoload=false': { default_generation_settings: { n_ctx: 4096 } }, '/v1/models': { data: [{ id: 'm', meta: { n_ctx_train: 99 } }] } }), 'llama.cpp').toBe(4096)
  expect(await ask({ '/v1/models': { data: [{ id: 'm', meta: { n_ctx_train: 99 } }] } }), 'the trained size is not the limit').toBeNull()
  expect(await ask({ '/api/v1/models': { models: [{ key: 'other', loaded_instances: [{ id: 'other', config: { context_length: 1 } }] }, { key: 'm', max_context_length: 9, loaded_instances: [{ id: 'm', config: { context_length: 8192 } }] }] } }), 'LM Studio').toBe(8192)
  expect(await ask({ '/api/v1/models': { models: [{ key: 'm', max_context_length: 9, loaded_instances: [] }] } }), 'LM Studio, not loaded').toBeNull()
  expect(await ask({ '/api/ps': { models: [{ name: 'm:latest', context_length: 16384 }] } }), 'Ollama').toBe(16384)
  expect(await ask({ '/v1/models': { data: [{ id: 'm', max_model_len: 2048 }] } }), 'vLLM').toBe(2048)
  expect(await ask({}), 'silent').toBeNull()
})

it('runs tools of tool servers in Brain: asks first, "always" covers the server, results reach the model', async () => {
  const { ref } = await connect(true), p = project()
  const s = await app.mcp.save({ name: 'test', transport: 'stdio', command: process.execPath, args: [path.resolve('tests/mcp-server.mjs')], url: '' })
  await app.mcp.setEnabled(s.id, true)
  const use = (tool: string, text: string) => ({ tool: `test__${tool}`, args: { text } })
  const id = brain.start({ projectId: p.id, modelRef: ref, text: script(use('echo', 'one'), use('shout', 'two'), use('shout', 'fail'), { text: 'Done.' }) }).id
  const first = await waiting(id)
  expect(first).toMatchObject({ server: 'test', target: 'echo', ask: { always: s.id, reasons: [] } })
  expect(first.input).toContain('"one"')
  brain.reply({ id: first.ask!.id, decision: 'always' })
  await ended(id)
  expect(tools(id).map((t) => [t.target, t.status, t.output])).toEqual([['echo', 'done', expect.stringContaining('echo one')], ['shout', 'done', 'TWO'], ['shout', 'failed', 'it broke']])
  expect((await app.mcp.list())[0]!.mode).toBe('always')
  const last = fake.seen.findLast((s) => s.body)!.body
  expect(last.tools.map((t: any) => t.function.name)).toEqual(expect.arrayContaining(['read', 'test__echo', 'test__shout']))
  expect(JSON.stringify(last.tools)).not.toContain('use_tool')
  expect(last.messages.flatMap((m: any) => m.tool_calls ?? []).map((c: any) => c.function)).toContainEqual({ name: 'test__shout', arguments: '{"text":"two"}' })
  expect(last.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content)[1]).toContain('TWO')
  // The conversation is the same in a follow-up.
  brain.send({ taskId: id, modelRef: ref, text: script({ text: 'Ok.' }) })
  await ended(id)
  expect(fake.seen.findLast((s) => s.body)!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content)[1]).toContain('TWO')
})

it('an allowance for one task ends with it, and a refused tool does not run', async () => {
  const { ref } = await connect(true), p = project(), [s] = await app.mcp.list()
  app.mcp.permit(s!.id, 'ask', 'x')
  app.mcp.here.set('new-task', s!.id, 'here')
  const call = { tool: 'test__echo', args: { text: 'a' } }
  const id = brain.start({ projectId: p.id, modelRef: ref, text: script(call, { text: 'Done.' }) }).id
  await ended(id)
  expect(tools(id)[0]).toMatchObject({ status: 'done' })
  const next = brain.start({ projectId: p.id, modelRef: ref, text: script(call, { text: 'Done.' }) }).id
  brain.reply({ id: (await waiting(next)).ask!.id, decision: 'deny', note: 'not now' })
  await ended(next)
  expect(tools(next)[0]).toMatchObject({ status: 'denied' })
  expect(JSON.stringify(fake.seen.findLast((s) => s.body)!.body.messages)).toContain('not now')
})

it('does not offer online services to a local-only project', async () => {
  app.db.run("INSERT INTO mcp_servers (id, name, transport, command, args, url, enabled, created_at) VALUES ('w', 'web', 'http', '', '[]', 'https://tools.example.com/mcp', 0, 1)")
  expect((await app.mcp.list()).map((x) => [x.name, x.web])).toEqual(expect.arrayContaining([['web', true], ['test', false]]))
  const served = (id: string) => (brain as any).served(id).map((t: any) => t.serverName)
  const real = app.mcp.tools.bind(app.mcp)
  app.mcp.tools = () => [...real(), { name: 'web__x', toolName: 'x', serverName: 'web', serverId: 'w', web: true, description: '', schema: {} }]
  expect(served(project(true).id)).not.toContain('web')
  expect(served(project(false).id)).toContain('web')
  app.mcp.tools = real
})

it('measures speed and time without the waiting', () => {
  let at = 1000
  const m = new Meter(() => at)
  expect(m.start()).toEqual({ phase: 'reading', since: 1000, perSecond: null })
  at = 3000
  let shown = m.add('reasoning', 'word')
  expect(shown).toMatchObject({ phase: 'thinking', since: 3000 })
  for (let i = 0; i < 100; i++) { at += 20; shown = m.add('reasoning', 'word') ?? shown }
  expect(shown!.perSecond).toBeCloseTo(50, 0)
  at += 20
  expect(m.add('text', 'word')).toMatchObject({ phase: 'writing', since: at })
  m.finish(102)
  m.pause(); at += 60_000; m.resume()
  const t = m.timing()
  expect(t.ms).toBe(2000 + 2020)
  expect(t.thinkingMs).toBe(2020)
  expect(t.perSecond).toBeCloseTo(102 / 2.02, 0)
  // Thinking that is counted but never sent: only the whole time fits.
  const hidden = new Meter(() => at)
  hidden.start(); at += 10_000; hidden.add('text', 'a'); at += 100; hidden.add('text', 'b'); hidden.finish(1000)
  expect(hidden.timing().perSecond).toBeCloseTo(1000 / 10.1, 0)
})
