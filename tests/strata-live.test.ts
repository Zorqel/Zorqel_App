import { appendFileSync, createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BUILT_IN } from '../src/shared/types'
import { Share } from '../src/main/share'
import { connectStrata } from '../src/main/strata/connect'
import { Strata } from '../src/main/strata/strata'
import { brainKit } from './brain-kit'
import { makeApp } from './setup'

// The real engine on a real graphics card. Runs only when asked, because it takes minutes and most of the memory:
// ZORQEL_LIVE_MODEL  folder with the model's files (only read)
// ZORQEL_LIVE_HOME   short, empty folder for the engine
// ZORQEL_LIVE_FILES  optional folder with the packages of the release, so they are not downloaded again
// ZORQEL_LIVE_LOG    optional file for the results
const { ZORQEL_LIVE_MODEL: model, ZORQEL_LIVE_HOME: home, ZORQEL_LIVE_FILES: files, ZORQEL_LIVE_LOG: log } = process.env

/** Takes a file from the folder when it is there. Its signature and checksum are still checked. */
const local = (async (u: string | URL, init?: RequestInit) => {
  const at = files && String(u).startsWith('https://github.com/') ? path.join(files, path.basename(String(u))) : ''
  if (!at || !existsSync(at)) return fetch(u, init)
  const from = Number(/bytes=(\d+)-/.exec(new Headers(init?.headers).get('range') ?? '')?.[1] ?? 0)
  return new Response(Readable.toWeb(createReadStream(at, { start: from })) as ReadableStream, { status: from ? 206 : 200, headers: { 'content-length': String(statSync(at).size - from) } })
}) as typeof fetch

describe.skipIf(!model || !home)('Strata on this device', () => {
  let k: Awaited<ReturnType<typeof brainKit>>, s: Strata
  const note = (o: object) => { const line = JSON.stringify(o); console.log(line); if (log) appendFileSync(log, line + '\n') }
  const timed = async (what: string, run: () => Promise<unknown>) => { const at = Date.now(); await run(); note({ what, seconds: Math.round((Date.now() - at) / 100) / 10 }) }
  const ref = () => k.app.connections.models().find((m) => m.connectionId === BUILT_IN)!.id
  beforeAll(async () => {
    k = await brainKit('strata-live')
    s = new Strata(home!, local)
    connectStrata(s, k.app.connections, k.app.gateway)
    let before = ''
    s.onChange = (x) => { if (x.text !== before) { before = x.text; note({ at: new Date().toISOString().slice(11, 19), phase: x.phase, text: x.text }) } }
  }, 60_000)
  afterAll(async () => { await s?.dispose(); await k?.close() }, 60_000)

  it('says what this device can do, installs and answers', async () => {
    note({ verdict: await s.check() })
    if (!s.state().version) await timed('install and first start', () => s.install({ folder: model!, reuse: true })).catch((e) => { note({ failed: (e as Error).message, log: s.lines().slice(-30) }); throw e })
    // The database of this test is new, so an engine from an earlier run is not in its list of models yet.
    else await timed('start', async () => { await s.start(); await s.prove() })
    const m = k.app.connections.model(ref())
    note({ state: s.state(), tools: m.tools, images: m.images, reasoning: m.reasoning, contextSize: m.contextSize, contextLive: m.contextLive })
    expect(s.state().phase).toBe('ready')
    expect(m).toMatchObject({ tools: 'yes', contextLive: true })
  }, 600_000)

  it('ends its thinking at the limit, and still answers', async () => {
    const run = async (thinkTokens: number) => {
      const seen = { limit: thinkTokens, reasoning: 0, text: '', usage: {} as object }, at = Date.now()
      for await (const e of k.app.gateway.stream({ modelRef: ref(), system: '', tools: [], thinkTokens, turns: [{ role: 'user', images: [], text: 'How many ways are there to put 8 queens on a chess board so that none attacks another? Work it out carefully, then answer with one number.' }] }, AbortSignal.timeout(150_000))) {
        if (e.type === 'reasoning') seen.reasoning += e.text.length
        else if (e.type === 'text') seen.text += e.text
        else if (e.type === 'done') seen.usage = e.usage
      }
      note({ ...seen, text: seen.text.slice(0, 300), ms: Date.now() - at })
      return seen
    }
    const short = await run(200)
    expect(short.text.trim()).not.toBe('')
    expect(short.reasoning, 'about four letters for a token, with room').toBeLessThan(200 * 8)
  }, 200_000)

  it('does a small task in Brain', async () => {
    const p = k.project({}), at = Date.now()
    const { id } = k.brain.start({ projectId: p.id, modelRef: ref(), rescueRef: null, text: 'Use Python with only its standard library. Create wordcount.py with a function count(text) that returns how often each word occurs, as a dict with lower-case words. Punctuation at the start or end of a word does not count. Write tests in test_wordcount.py with unittest and run them until all pass.' })
    await k.app.waitFor(() => !!k.task(id).decision || !['running', 'waiting'].includes(k.task(id).state), 280_000).catch(() => {})
    note({ brain: k.task(id).state, decision: k.task(id).decision, seconds: Math.round((Date.now() - at) / 1000), tools: k.tools(id).map((t) => `${t.tool} ${String(t.target).slice(0, 80)} ${t.status}`), notes: k.notes(id) })
    expect([k.task(id).state, p.has('wordcount.py'), p.has('test_wordcount.py')]).toEqual(['done', true, true])
  }, 300_000)

  it('answers another Zorqel through the shared address', async () => {
    const share = new Share(k.app.db, k.app.vault, k.app.connections, k.app.gateway, { networks: () => [{ id: 'Test', address: '127.0.0.1', encrypted: false }] }), other = makeApp()
    try {
      await share.turnOn('Test')
      const from = await other.connect(share.state().address!, k.app.connections.model(ref()).modelId, 'custom', await share.key())
      await other.connections.readContext(from)
      const ask = async (app: typeof other, modelRef: string, text: string, tools: any[] = [], signal = AbortSignal.timeout(60_000)) => {
        const seen = { text: '', calls: [] as any[], first: 0 }, at = Date.now()
        for await (const e of app.gateway.stream({ modelRef, system: '', tools, thinkTokens: 300, turns: [{ role: 'user', images: [], text }] }, signal)) { seen.first ||= Date.now() - at; if (e.type === 'text') seen.text += e.text; else if (e.type === 'done') seen.calls = e.calls }
        return { ...seen, ms: Date.now() - at }
      }
      const plain = 'Reply with one short sentence: what is the capital of Norway?'
      const shared = await ask(other, from, plain), direct = await ask(k.app, ref(), plain)
      note({ what: 'shared', context: other.connections.model(from).contextSize, shared, direct })
      expect(shared.text).toContain('Oslo')
      const tool = await ask(other, from, 'What is the weather in Oslo? Use the tool.', [{ name: 'get_weather', description: 'Get the current weather for a city.', schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }])
      note({ what: 'shared tool call', calls: tool.calls })
      expect(tool.calls[0]?.name).toBe('get_weather')
      // Three at once wait for each other, and one that goes away does not hold up the rest.
      const leave = new AbortController(), at = Date.now(), long = ask(other, from, 'Write a very long story about the sea.', [], leave.signal).then(() => leave.signal.aborted ? 'left' : 'whole')
      setTimeout(() => leave.abort(), 3000)
      const [first, ...rest] = await Promise.all([long, ask(other, from, plain), ask(other, from, plain)])
      note({ what: 'three at once, one left after 3 s', first, seconds: (Date.now() - at) / 1000, answers: rest.map((a) => a.text) })
      expect(first).toBe('left')
      expect(rest.every((a) => a.text.includes('Oslo'))).toBe(true)
    } finally { await share.dispose(); await other.close() }
  }, 200_000)

  it('shows its real numbers, here and on another Zorqel, without costing speed', async () => {
    const share = new Share(k.app.db, k.app.vault, k.app.connections, k.app.gateway, { networks: () => [{ id: 'Test', address: '127.0.0.1', encrypted: false }] }), other = makeApp()
    try {
      await share.turnOn('Test')
      const from = await other.connect(share.state().address!, k.app.connections.model(ref()).modelId, 'custom', await share.key())
      const write = async (look: boolean) => {
        const seen: object[] = [], timer = look ? setInterval(() => void other.connections.monitor(from).then((m) => m && seen.push(m)), 2000) : undefined
        try { for await (const e of k.app.gateway.stream({ modelRef: ref(), system: '', tools: [], thinkTokens: 0, turns: [{ role: 'user', images: [], text: 'Count from 1 to 200 in words, one number on each line.' }] }, AbortSignal.timeout(60_000))) void e } finally { clearInterval(timer) }
        // It is read again only after a second.
        await new Promise((r) => setTimeout(r, 1500))
        return { seen, after: (await s.monitor()) }
      }
      const speeds: { look: boolean; writing: number }[] = []
      let busy: any = null
      for (const look of [false, true, false, true]) { const r = await write(look); speeds.push({ look, writing: r.after.last!.writing! }); busy ??= r.seen.at(-1) ?? null }
      note({ what: 'monitor', idle: await s.monitor(), busy, speeds, room: await s.room() })
      expect(busy).toMatchObject({ phase: 'ready', active: 1 })
      for (const v of [busy.writing, busy.used, busy.card.used, busy.card.total, busy.card.load, busy.card.temperature, busy.memory.used]) expect(v).toBeGreaterThan(0)
      expect(await s.monitor()).toMatchObject({ active: 0, waiting: 0, writing: null })
      const mean = (look: boolean) => { const v = speeds.filter((x) => x.look === look).map((x) => x.writing); return v.reduce((a, b) => a + b, 0) / v.length }
      // Two runs each differ by some percent on their own. D45 has the exact comparison.
      expect(mean(true), 'looking must not slow it down').toBeGreaterThan(mean(false) * 0.9)
    } finally { await share.dispose(); await other.close() }
  }, 200_000)

  it('loads with other settings, sees pictures, and measures what drafting brings', async () => {
    const before = s.state().settings
    try {
      // Twice each and in turns, so a slow moment does not count for one side only.
      for (const drafting of [0, 3, 2, 4, 0, 3]) {
        await timed(`load with drafting ${drafting}`, () => s.configure({ drafting }))
        await timed('speed test', () => s.measure())
        const { speeds: [now], less } = s.state()
        note({ drafting, reading: now!.reading, code: now!.code, text: now!.text, less, room: await s.room() })
      }
      await timed('load with pictures and a smaller context', () => s.configure({ pictures: 'card', context: 65_536, memory: 'q4_0', answers: 2 }))
      const { model: m, notes } = await k.app.gateway.check(ref())
      note({ pictures: m.images, notes, contextSize: m.contextSize, pictureFrom: s.state().can.pictures })
      expect(m).toMatchObject({ images: 'yes', tools: 'yes', contextSize: 65_536 })
      const of = (drafting: number) => { const v = s.state().speeds.filter((x) => x.settings.drafting === drafting).map((x) => x.code); return v.reduce((a, b) => a + b, 0) / v.length }
      expect(of(3), 'the recommended drafting must be faster for code than none').toBeGreaterThan(of(0))
    } finally { await s.configure(before) }
  }, 900_000)

  it('stops, starts again, and leaves no key on the disk', async () => {
    const { apiKey } = s.address()!
    for (const f of ['zorqel.json', 'strata-qwen4-35b-a3b-ud-iq4_xs.json', 'strata-qwen4-35b-a3b-ud-iq4_xs.log']) {
      const at = path.join(home!, s.state().version!, 'install', f)
      if (existsSync(at)) expect(readFileSync(at, 'utf8').includes(apiKey), f).toBe(false)
    }
    await timed('stop', () => s.stop())
    expect(s.state().phase).toBe('stopped')
    await timed('start again', () => s.start())
    expect(s.state().phase).toBe('ready')
  }, 300_000)
})
