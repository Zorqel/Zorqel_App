import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { brainKit, read, say, write } from './brain-kit'
import { late } from './fake-server'

// Spending limits, privacy and the record of who took part, with the real OpenCode.
let k: Awaited<ReturnType<typeof brainKit>>
beforeAll(async () => { k = await brainKit('limits') })
afterEach(async (ctx) => k.after(ctx.task.result?.state === 'fail', ctx.task.name))
afterAll(async () => k.close())
const consent = (id: string) => k.brain.consent({ projectId: id, connectionId: k.app.connections.model(k.cloud).connectionId })
const loop = [read('a.txt'), read('a.txt'), read('a.txt')]

it('stops a cloud main model at the limit and says why', async () => {
  const p = k.project({}); consent(p.id)
  k.kit.settings.taskUsd = 0.02
  k.plays(...Array.from({ length: 200 }, (_, i) => write(`f${i % 7}.txt`, `${i}`)))
  const { id } = k.brain.start({ projectId: p.id, modelRef: k.cloud, text: 'Go.' })
  // Each scripted call costs $0.00014 and may cost much more, so the limit comes before the money is gone.
  await k.ended(id)
  expect(k.task(id).state).toBe('stopped')
  expect(k.notes(id).at(-1)).toContain('spending limit for this task ($0.02)')
  expect(k.brain.panel(id).spend.task.usd).toBeLessThanOrEqual(0.02)
  expect(k.toMain()[0].max_tokens).toBeGreaterThan(0)
})

it('names every provider before code is sent, and local only blocks the rescue model even during a task', async () => {
  const p = k.project({ 'a.txt': 'x' }), input = { projectId: p.id, modelRef: k.main, rescueRef: k.cloud, text: 'Go.' }
  expect(k.brain.check(input).consents).toMatchObject([{ host: 'cloud.example.com', models: ['small-model'] }])
  expect(() => k.brain.start(input)).toThrow('confirm first')
  expect(() => k.brain.check({ ...input, rescueRef: k.main })).toThrow('cannot rescue itself')
  consent(p.id)
  k.plays(late(600, loop[0]!), ...loop.slice(1), say('Done.'))
  const { id } = k.brain.start(input)
  k.brain.updateProject({ id: p.id, localOnly: true })
  await k.ended(id)
  expect(k.reports()).toHaveLength(0)
  expect(k.notes(id).join()).toContain('local only')
  expect(k.task(id).state).toBe('done')
  expect(() => k.brain.start(input)).toThrow('local only')
})

it('removes secrets from what the rescue model sees', async () => {
  const p = k.project({ 'a.txt': 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789\n' }); consent(p.id)
  k.plays(write('b.txt', 'key sk-abcdefghijklmnopqrstuvwx\n'), ...loop, say('Done.'))
  const { id } = k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: k.cloud, text: 'Use the token ghp_abcdefghijklmnopqrstuvwxyz0123456789.' })
  await k.ended(id)
  expect(k.reports()).toHaveLength(1)
  expect(k.told(k.reports()[0])).toContain('secret removed by Zorqel')
  expect(JSON.stringify(k.reports())).not.toMatch(/ghp_abc|sk-abc/)
})

it('records every model that took part, and what the rescue cost', async () => {
  const p = k.project({ 'a.txt': 'x' }); consent(p.id)
  k.plays(...loop, say('Done.'))
  const { id } = k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: k.cloud, text: 'Go.' })
  await k.ended(id)
  const { sources, rescues } = k.brain.panel(id)
  expect(sources.map((s) => `${s.host.split(':')[0]} ${s.roles.join('+')}`)).toEqual(['127.0.0.1 main', 'cloud.example.com rescue'])
  expect(rescues.list[0]!.cost).toEqual({ usd: 0.00014, tokens: 120, local: false })
  expect(k.app.db.get('SELECT count(*) n FROM model_calls WHERE task_id = ?', id)!.n).toBe(k.fake.seen.filter((s) => s.body?.messages).length)
  expect(k.brain.learning.progress(null).all.alone, 'helped, so not done alone').toBe(0)
})

it('checks claims about tests before it believes them', async () => {
  const p = k.project({})
  k.plays(write('a.txt', 'x'), say('Done. All tests pass.'), say('Done. All tests pass.'))
  const { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Go.' })
  await k.ended(id)
  expect(k.brain.panel(id).troubles.at(-1)).toMatchObject({ rule: 'unsupported_claim', found: 'It says tests pass, but no tests ran in this task.', action: 'asked the model to check' })
  expect(k.notes(id).at(-1)).toContain('could not confirm')
  expect(k.told(k.toMain()[2])).toContain('compared your summary')
})
