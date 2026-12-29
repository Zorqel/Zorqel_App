import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { brainKit, read, say, shell, write } from './brain-kit'
import { advice, KEY, late } from './fake-server'

// Problems the owner found with real providers.
let k: Awaited<ReturnType<typeof brainKit>>, openai: string
beforeAll(async () => { k = await brainKit('live'); openai = await k.app.connect(`${k.fake.url}/v1`, 'small-model.gguf', 'openai', KEY) })
afterEach(async (ctx) => { await k.after(ctx.task.result?.state === 'fail', ctx.task.name); k.fake.props = undefined})
afterAll(async () => k.close())
const cloud = (id: string) => k.brain.consent({ projectId: id, connectionId: k.app.connections.model(openai).connectionId })
/** The same step three times, so the rescue model is asked. */
const loop = [read('a.txt'), read('a.txt'), read('a.txt')]
const asked = () => k.fake.seen.filter((s) => s.path.endsWith('/responses')).map((s) => s.body)

describe('OpenAI', () => {
  it('uses the Responses interface with tools, stores nothing there, and sends its sealed reasoning back', async () => {
    k.fake.forms = { submit_steps: (b) => (b.messages.some((m: any) => m.role === 'tool') ? { tool: 'submit_steps', args: { steps: [{ title: 'READ-IT', goal: 'g', test: 'node --version' }] } } : { tool: 'read_file', args: { path: 'a.txt' } }) }
    k.plays(shell('node --version'), say('Done.'), say('Done.'))
    const p = k.project({ 'a.txt': 'hello' }); cloud(p.id)
    const { id } = k.brain.start({ projectId: p.id, modelRef: k.main, plannerRef: openai, text: 'Go.' })
    await k.ended(id)
    expect(k.task(id).parts).toMatchObject([{ title: 'READ-IT', status: 'done' }])
    const [first, second] = asked()
    expect(first).toMatchObject({ store: false, stream: true, instructions: expect.stringContaining('You are the planner') })
    expect(first.tools[0]).toMatchObject({ type: 'function', name: 'list_files', strict: false })
    expect(second.input.slice(1).map((i: any) => i.type)).toEqual(['reasoning', 'function_call', 'function_call_output'])
    expect(second.input[1].encrypted_content).toBe('SEALED')
    expect(second.input[3].call_id).toBe(second.input[2].call_id)
  })

  it('also works as the main model in Brain and in Chat', async () => {
    k.plays(write('a.txt', 'hello'), say('Done.'))
    const p = k.project({}); cloud(p.id)
    const { id } = k.brain.start({ projectId: p.id, modelRef: openai, text: 'Go.' })
    await k.ended(id)
    expect([k.task(id).state, p.has('a.txt')]).toEqual(['done', true])
    k.fake.main = undefined
    expect(await k.app.say(k.app.chats.create({ projectId: null, modelRef: openai }).id, openai, 'hi')).toMatchObject({ status: 'complete', text: 'Reply to: hi', usage: { input: 60, cacheRead: 40, output: 20 } })
  })
})

describe('a rescue model that fails', () => {
  it('gets a second try with less thinking when its reply was used up before an answer', async () => {
    let tries = 0
    k.fake.rescue = () => (++tries === 1 ? { cutCall: { tool: 'x', args: { summary: 'a long text' } } } : advice({ cause: 'SHORT' }))
    k.plays(...loop, say('Done.'))
    const p = k.project({ 'a.txt': 'x' }), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: k.helper, text: 'Go.' })
    await k.ended(id)
    expect(k.brain.panel(id).rescues.list).toMatchObject([{ answer: { cause: 'SHORT' } }])
    const [first, second] = k.reports()
    expect(first.chat_template_kwargs).toBeUndefined()
    expect(second.chat_template_kwargs).toEqual({ reasoning_effort: 'low' })
    expect(k.told(second)).toBe(k.told(first))
  })

  it('shows what the provider said, in the conversation and in the log, without the key', async () => {
    k.fake.rescue = () => ({ status: 400 })
    k.plays(...loop, say('Done.'))
    const p = k.project({ 'a.txt': 'x' }); cloud(p.id)
    const { id } = k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: openai, text: 'Go.' })
    await k.ended(id)
    const panel = k.brain.panel(id)
    expect(k.notes(id).join()).toContain('The provider rejected the request. It said: HTTP 400: scripted failure')
    expect(panel.log.find((c) => c.outcome === 'bad_request')).toMatchObject({ role: 'rescue', detail: expect.stringContaining('scripted failure') })
    expect(k.reports(), 'such an answer is final, so nothing is sent twice').toHaveLength(1)
    expect(JSON.stringify(panel)).not.toContain(KEY)
  })
})

it('thinks in parts on llama.cpp: a stretch ends, the reply goes on, and the model may think again', async () => {
  k.fake.props = { build_info: 'b9000', default_generation_settings: { n_ctx: 128_000 } }
  k.kit.settings.thinkingPart = 500
  k.plays({ ponder: 2000, ...write('a.txt', 'x') } as never, { ponder: 2000, ...shell('echo hi') } as never, say('Done.'))
  const p = k.project({}), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Hard.' })
  await k.ended(id)
  expect([k.task(id).state, p.has('a.txt')]).toEqual(['done', true])
  expect(k.fake.seen.filter((s) => s.path.endsWith('/control'))).toHaveLength(2)
  expect(k.toMain()).toHaveLength(3)
  expect(k.notes(id)).toEqual(['The model thinks in parts: after about 500 tokens it writes or acts, and then thinks again.'])
  expect(k.brain.panel(id).troubles, 'normal work, not a problem').toEqual([])
})

it('keeps the beginning of the conversation the same during a task, so a local server reads it once', async () => {
  k.plays(read('a.txt'), { tool: 'report_stuck', args: { reason: 'r' } }, write('b.txt', 'x'), say('Done.'))
  const p = k.project({ 'a.txt': 'x' }), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: k.helper, text: 'Go.' })
  await k.ended(id)
  const start = k.toMain().map((b) => JSON.stringify([b.tools, b.messages[0], b.messages[1]]))
  expect([start.length, new Set(start).size]).toEqual([4, 1])
})

it('tells the model why an edit cannot work instead of asking the user', async () => {
  const edit = (oldString: string) => ({ tool: 'edit', args: { path: 'a.md', oldString, newString: 'x' } })
  k.plays(edit('not there'), edit('twice'), edit('one\ntwice\nthrice'), edit('one'), say('Done.'))
  const p = k.project({ 'a.md': 'one\ntwice\ntwice\n' }), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Go.' })
  await k.ended(id)
  expect(k.tools(id).map((t) => t.status)).toEqual(['failed', 'failed', 'failed', 'done'])
  expect(JSON.stringify(k.toMain()[2].messages)).toMatch(/is not in a\.md[\s\S]*is 2 times in a\.md/)
  expect(k.tools(id)[2]!.output).toContain('Line 3 of your oldString is the first that does not fit: "thrice". The file has there: "twice".')
  expect(p.read('a.md')).toBe('x\ntwice\ntwice\n')
})

it('shows how far a llama.cpp server has read, and asks only such a server for it', async () => {
  k.fake.props = { build_info: 'b9000', default_generation_settings: { n_ctx: 128_000 } }
  k.plays({ reads: [10, 60, 100], text: 'Done.' } as never)
  const p = k.project({}), start = k.app.events.length, { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Go.' })
  await k.ended(id)
  expect(k.toMain()[0]).toMatchObject({ return_progress: true, sse_ping_interval: 15 })
  expect(k.app.events.slice(start).flatMap((e) => (e.type === 'speed' && e.speed?.read !== undefined ? [e.speed.read] : []))).toEqual(expect.arrayContaining([0.6, 1]))
  k.fake.props = undefined
  k.plays(say('Done.'))
  const q = k.project({}), other = k.brain.start({ projectId: q.id, modelRef: k.main, text: 'Go.' })
  await k.ended(other.id)
  expect(k.toMain().at(-1)).not.toHaveProperty('return_progress')
})

it('writes a summary only when the context is full, and never at the same time as the work', async () => {
  k.fake.props = { build_info: 'b9000', default_generation_settings: { n_ctx: 64_000 } }
  const big = 'some words that fill the context of the model\n'.repeat(500), size = (b: any) => Math.round(JSON.stringify(b.messages).length / 4), log: { at: number; summary: boolean; size: number }[] = []
  k.fake.usage = size
  k.fake.main = (b) => {
    const summary = k.told(b).startsWith('You MUST summarize'), work = log.filter((x) => !x.summary).length
    log.push({ at: Date.now(), summary, size: size(b) })
    if (summary) return late(1500, say('## Objective\n- Read files\n\n## Requirements\n- (none)\n\n## Decisions\n- (none)\n\n## Work State\n### Completed\n- (none)\n\n### Active\n- KEPT-POINT\n\n### Blocked\n- (none)\n\n## Next Move\n1. go on\n\n## Relevant Files\n(none)\n\n## Important Context\n- (none)'))
    return work < 11 ? { tool: 'read', args: { path: `f${work}.txt` } } : say('Done.')
  }
  const p = k.project(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`f${i}.txt`, big]))), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Read all.' })
  await k.ended(id)
  k.fake.usage = undefined
  expect(k.task(id).state).toBe('done')
  const at = log.findIndex((x) => x.summary)
  expect(log.filter((x) => x.summary).length, JSON.stringify(log)).toBeGreaterThanOrEqual(1)
  expect(log[at - 1]!.size, JSON.stringify(log.map((x) => [x.at - log[0]!.at, x.summary, x.size]))).toBeGreaterThan(38_000)
  expect(log[at + 1]!.at - log[at]!.at, 'the work waits for it').toBeGreaterThanOrEqual(1450)
  expect(log[at + 1]!.size).toBeLessThan(log[at]!.size)
  expect(JSON.stringify(k.toMain().at(-1)!.messages)).toContain('KEPT-POINT')
})
