import { appendFileSync, createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { deflateSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MODELS } from '../src/main/strata/catalog'
import { connectStrata } from '../src/main/strata/connect'
import { Strata } from '../src/main/strata/strata'
import { brainKit } from './brain-kit'

// Every built-in model with the real engine on a real graphics card. A version is only offered to users after this passed for it, and its
// card is entered in `ran` in src/main/strata/catalog.ts. It downloads much, so it runs only when asked:
// ZORQEL_TRY         versions, for example "ornith/Q4_K_M glimmer/GSQ-RCO-IQ3_XXS"
// ZORQEL_TRY_HOME    short folder for the engine
// ZORQEL_TRY_MODELS  folder for models that are downloaded
// ZORQEL_TRY_HAVE    optional folders with files that are already there, with ; between them (only read)
// ZORQEL_TRY_FILES   optional folder with packages of the engine
// ZORQEL_TRY_LOG     file for the results, one line for each
// ZORQEL_TRY_KEEP    1: downloaded files stay
const { ZORQEL_TRY: wanted = '', ZORQEL_TRY_HOME: home, ZORQEL_TRY_MODELS: folder, ZORQEL_TRY_HAVE: have = '', ZORQEL_TRY_FILES: files, ZORQEL_TRY_LOG: log, ZORQEL_TRY_KEEP: keep } = process.env
const ids = wanted.split(/[\s,]+/).filter(Boolean)

const local = (async (u: string | URL, init?: RequestInit) => {
  const at = files && String(u).startsWith('https://github.com/') ? path.join(files, path.basename(String(u))) : ''
  if (!at || !existsSync(at)) return fetch(u, init)
  const from = Number(/bytes=(\d+)-/.exec(new Headers(init?.headers).get('range') ?? '')?.[1] ?? 0)
  return new Response(Readable.toWeb(createReadStream(at, { start: from })) as ReadableStream, { status: from ? 206 : 200, headers: { 'content-length': String(statSync(at).size - from) } })
}) as typeof fetch

/** A plain red picture of 64 x 64. */
function red(): string {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1 } return ~c >>> 0 }
  const part = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out }
  const head = Buffer.alloc(13); head.writeUInt32BE(64, 0); head.writeUInt32BE(64, 4); head.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: 64 }, () => Buffer.from([230, 20, 20])))])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(Buffer.concat(Array.from({ length: 64 }, () => row)))), part('IEND', Buffer.alloc(0))]).toString('base64')
}

describe.skipIf(!ids.length || !home || !folder)('built-in models on this PC', () => {
  let k: Awaited<ReturnType<typeof brainKit>>, s: Strata, now = ''
  const note = (o: object) => { const line = JSON.stringify({ model: now, ...o }); console.log(line); if (log) appendFileSync(log, line + '\n') }
  const ref = () => k.app.connections.builtInModel()!.id
  const ask = async (text: string, more: { tools?: any[]; images?: { mime: string; base64: string }[] } = {}) => {
    const seen = { text: '', calls: [] as any[] }
    for await (const e of k.app.gateway.stream({ modelRef: ref(), system: '', tools: more.tools ?? [], thinkTokens: 400, turns: [{ role: 'user', images: more.images ?? [], text }] }, AbortSignal.timeout(120_000))) if (e.type === 'text') seen.text += e.text; else if (e.type === 'done') seen.calls = e.calls
    return seen
  }
  beforeAll(async () => {
    k = await brainKit('strata-models')
    s = new Strata(home!, local, { folder: folder!, untested: true })
    connectStrata(s, k.app.connections, k.app.gateway)
    let before = ''
    s.onChange = (x) => { if (x.text !== before) { before = x.text; note({ at: new Date().toISOString().slice(11, 19), phase: x.phase, text: x.text }) } }
  }, 60_000)
  afterAll(async () => { await s?.dispose(); await k?.close() }, 60_000)

  it.each(ids.length ? ids : ['nothing'])('%s answers, uses tools, sees a picture and does a task in Brain', async (id) => {
    now = id
    const m = MODELS.find((x) => x.id === id)!, found = have.split(';').filter(Boolean).flatMap((d) => { try { return [s.choose(d, true, id)] } catch { return [] } })[0], result: Record<string, unknown> = {}
    expect(m, 'it is in the list').toBeDefined()
    note({ verdict: await s.check(m), found: found?.folder ?? null })
    try {
      let at = Date.now()
      if (s.state().installed.includes(id)) { if (s.state().chosen !== id) await s.switchTo(id); else await s.start(); await s.prove() }
      else await s.install(found ? { ...found, id } : { folder: path.join(folder!, m.family), reuse: false, id })
      result.installSeconds = Math.round((Date.now() - at) / 1000)
      const { model, notes } = await k.app.gateway.check(ref())
      Object.assign(result, { notes, tools: model.tools, images: model.images, reasoning: model.reasoning, context: model.contextSize, less: s.state().less, lowered: s.state().lowered })
      result.chat = (await ask('Reply with one short sentence: what is the capital of Norway?')).text.slice(0, 200)
      let right = 0
      for (const city of ['Oslo', 'Paris', 'Rome', 'Cairo', 'Lima', 'Tokyo', 'Delhi', 'Quito']) {
        const [call] = (await ask(`What is the weather in ${city}? Use the tool.`, { tools: [{ name: 'get_weather', description: 'Get the current weather for a city.', schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }] })).calls
        try { if (call?.name === 'get_weather' && String(JSON.parse(call.args).city).includes(city)) right++ } catch { /* Not a valid call. */ }
      }
      result.toolCalls = `${right} of 8`
      result.picture = model.images === 'yes' ? (await ask('Which colour has this picture? Answer with one word.', { images: [{ mime: 'image/png', base64: red() }] })).text.trim().slice(0, 100) : 'not read'
      await s.measure()
      const [speed] = s.state().speeds
      result.speed = speed && { reading: Math.round(speed.reading), code: Math.round(speed.code), text: Math.round(speed.text) }
      const { card, memory } = await s.monitor()
      Object.assign(result, { card, memory, room: await s.room() })
      const p = k.project({}); at = Date.now()
      const task = k.brain.start({ projectId: p.id, modelRef: ref(), rescueRef: null, text: 'Use Python with only its standard library. Create wordcount.py with a function count(text) that returns how often each word occurs, as a dict with lower-case words. Punctuation at the start or end of a word does not count. Write tests in test_wordcount.py with unittest and run them until all pass.' })
      await k.app.waitFor(() => !!k.task(task.id).decision || !['running', 'waiting'].includes(k.task(task.id).state), 400_000).catch(() => {})
      Object.assign(result, { brain: k.task(task.id).state, brainSeconds: Math.round((Date.now() - at) / 1000), files: [p.has('wordcount.py'), p.has('test_wordcount.py')] })
      // The key must be nowhere, and no conversation on the disk.
      const install = path.join(home!, s.state().version!, 'install'), { apiKey } = s.address()!
      for (const f of readdirSync(install, { withFileTypes: true })) if (f.isFile()) expect(readFileSync(path.join(install, f.name), 'utf8').includes(apiKey), f.name).toBe(false)
      // Under whatever name the engine would keep them.
      result.conversations = readdirSync(path.join(home!, s.state().version!), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /[\\/](conversations?|conversation-cache|spill)([\\/]|$)/i.test(e.parentPath)).length
    } catch (e) { result.failed = (e as Error).message; result.log = s.lines().slice(-40); throw e } finally {
      note({ result })
      if (!keep && !found) await s.remove({ files: true, id }).catch(() => {})
    }
    expect(result).toMatchObject({ tools: 'yes', brain: 'done', files: [true, true], conversations: 0 })
    expect(result.chat).toContain('Oslo')
    expect(Number(String(result.toolCalls)[0]), 'tool calls').toBeGreaterThanOrEqual(7)
    if (result.images === 'yes') expect(String(result.picture)).toMatch(/red/i)
  }, 6 * 3_600_000)
})
