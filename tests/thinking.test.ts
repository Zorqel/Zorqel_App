import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { brainKit, say, write } from './brain-kit'
import { advice } from './fake-server'

// Long thinking on a hard task: the model must never lose what it has thought.
let k: Awaited<ReturnType<typeof brainKit>>
beforeAll(async () => { k = await brainKit('thinking'); k.fake.contextLength = 128_000 })
afterEach(async (ctx) => { await k.after(ctx.task.result?.state === 'fail', ctx.task.name); k.fake.props = undefined })
afterAll(async () => k.close())
const start = (rescue: string | null = null) => { const p = k.project({}); return { p, id: k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: rescue, text: 'A hard task.' }).id } }
const llama = { build_info: 'b9000', default_generation_settings: { n_ctx: 128_000 } }

it('ends the thinking on llama.cpp without stopping the reply, so nothing is lost and nobody starts again', async () => {
  k.fake.props = llama
  k.kit.settings.thinkingTokens = 1000
  k.plays({ ponder: 2000, ...write('a.txt', 'x') } as never, say('Done.'))
  const { p, id } = start(k.helper)
  await k.ended(id)
  expect([k.task(id).state, p.has('a.txt')]).toEqual(['done', true])
  expect(k.toMain()[0].reasoning_control).toBe(true)
  const asked = k.fake.seen.filter((s) => s.path.endsWith('/control'))
  expect(asked.map((s) => s.body)).toEqual([{ id: expect.stringMatching(/^chatcmpl-/), action: 'reasoning_end', model: 'small-model.gguf' }])
  expect(k.toMain(), 'one reply with the thinking and the step, then the result').toHaveLength(2)
  expect(k.notes(id)[0]).toContain('asked the server to end the thinking')
  expect(k.reports(), 'the rescue model is not called for that').toHaveLength(0)
})

it('gives the thinking back when the server cannot end it, and does not call the rescue model at once', async () => {
  k.kit.settings.thinkingTokens = 1000
  k.fake.rescue = () => advice({ approach: 'Decide now' })
  k.plays({ ponder: 2000, name: 'first' }, { ponder: 2000, name: 'second' }, write('a.txt', 'x'), say('Done.'))
  const { p, id } = start(k.helper)
  await k.ended(id)
  expect([k.task(id).state, p.has('a.txt')]).toEqual(['done', true])
  expect(k.toMain()[0]).not.toHaveProperty('reasoning_control')
  const [, second, third] = k.toMain().map(k.told), all = JSON.stringify(k.toMain()[2].messages)
  for (const part of ['IDEA-first-0:', 'IDEA-first-30:', 'Do not start again from the beginning']) expect(second).toContain(part)
  expect(second).not.toContain('The current approach')
  expect(third, 'it only thought again, so now it is stuck').toContain('Decide now')
  expect(all, 'the fresh conversation begins without the old thoughts').not.toContain('IDEA-')
  expect(k.reports()).toHaveLength(1)
})

it('goes on from the unfinished thinking after the user stopped the task', async () => {
  k.plays({ ponder: 2000 })
  const { id } = start()
  await k.app.waitFor(() => k.brain.steps(id).some((s) => s.kind === 'reasoning' && s.text.length > 3000), 15_000)
  await k.brain.stop(id)
  k.plays(say('Done.'))
  k.brain.send({ taskId: id, modelRef: k.main, text: 'Go on' })
  await k.ended(id)
  expect(k.told(k.toMain().at(-1))).toMatch(/IDEA-a-10[\s\S]*Go on$/)
})
