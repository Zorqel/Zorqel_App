import { appendFileSync, createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BUILT_IN } from '../src/shared/types'
import { connectStrata } from '../src/main/strata/connect'
import { Strata } from '../src/main/strata/strata'
import { brainKit } from './brain-kit'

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

describe.skipIf(!model || !home)('Strata on this PC', () => {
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

  it('says what this PC can do, installs and answers', async () => {
    note({ verdict: await s.check() })
    if (!s.state().version) await timed('install and first start', () => s.install({ folder: model!, reuse: true })).catch((e) => { note({ failed: (e as Error).message, log: s.lines().slice(-30) }); throw e })
    else await timed('start', () => s.start())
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
