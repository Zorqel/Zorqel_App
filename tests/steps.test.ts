import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { brainKit, say, shell, write } from './brain-kit'
import type { Play } from './fake-server'

// Step mode, hand over and replies that were cut off, with the real OpenCode.
let k: Awaited<ReturnType<typeof brainKit>>
beforeAll(async () => { k = await brainKit('steps') })
afterEach(async (ctx) => k.after(ctx.task.result?.state === 'fail', ctx.task.name))
afterAll(async () => k.close())

const testOf = (name: string) => `node --test ${name}.test.js`
const planned = (...names: string[]): Play => ({ tool: 'submit_steps', args: { steps: names.map((n) => ({ title: `Build ${n}`, goal: `Write ${n}.js that exports the number for ${n}. ONLY-${n.toUpperCase()}`, test: testOf(n) })) } })
const files = Object.fromEntries(['one', 'two'].map((n) => [`${n}.test.js`, `import test from 'node:test'\nimport assert from 'node:assert'\ntest('${n}', async () => assert.equal((await import('./${n}.js')).default, '${n}'))\n`]))
const right = (n: string) => write(`${n}.js`, `export default '${n}'\n`), wrong = (n: string, i = 0) => write(`${n}.js`, `export default 'wrong ${i}'\n`)
const start = (rescue: string | null = null) => {
  const p = k.project({ 'package.json': '{"type":"module"}', ...files })
  return { p, id: k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: rescue, plannerRef: k.strong, text: 'Build one and two.' }).id }
}
const parts = (id: string) => k.task(id).parts.map((p) => [p.status, p.by])

describe('step mode', () => {
  it('works on one step at a time in a fresh context, and goes on only when its test passes', async () => {
    k.fake.forms = { submit_steps: () => planned('one', 'two') }
    k.plays(right('one'), say('Step one is done, trust me.'), shell(testOf('one')), say('Now it passed. OLD-TALK'), right('two'), shell(testOf('two')), say('Two is done.'), shell('node --test'), say('Everything is built.'))
    const { id } = start()
    await k.ended(id)
    expect(k.task(id).state).toBe('done')
    expect(parts(id)).toEqual([['done', 'alone'], ['done', 'alone']])
    const told = k.toMain().map(k.told)
    expect(told[0]).toContain('# Your step: 1 of 2, Build one')
    expect(told[0]).toContain('ONLY-ONE')
    expect(told[0], 'later steps are not shown').not.toContain('ONLY-TWO')
    expect(told[2], 'saying so is not enough').toContain(`The step is not done. "${testOf('one')}" did not run in this step.`)
    const two = k.toMain().find((b) => k.told(b).includes('# Your step: 2 of 2'))!
    expect(two.messages.filter((m: any) => m.role !== 'system'), 'a new conversation').toHaveLength(1)
    expect(JSON.stringify(two.messages)).not.toContain('OLD-TALK')
    expect(k.told(two)).toContain('# Steps that are done\n- Build one')
    expect(told.at(-1)).toContain('All 2 steps passed their tests')
    expect(k.brain.learning.progress(null).all).toMatchObject({ stepsAlone: 2, stepsHelped: 0, stepsHanded: 0 })
    expect(k.brain.panel(id).verified).toMatchObject({ ok: true })
  })

  it('pauses after two failed tries, hands over only this step, and suggests a note', async () => {
    k.fake.forms = { submit_steps: () => planned('one', 'two') }
    const lesson = k.fake.lesson
    k.fake.lesson = () => JSON.stringify({ situation: 'When one.js should export its own name', wrong: 'The small model exported a wrong text', worked: 'Export exactly the text the test expects', type: 'project' })
    k.plays(wrong('one'), shell(testOf('one')), say('Done.'), wrong('one', 1), shell(testOf('one')), say('Done.'),
      (b) => { expect(b.model).toBe('strong'); return right('one') }, shell(testOf('one')), say('Solved.'),
      (b) => { expect(b.model).toBe('small-model.gguf'); return right('two') }, shell(testOf('two')), say('Done.'), shell('node --test'), say('Done.'))
    const { p, id } = start(), q = await k.asked(id)
    expect(q).toMatchObject({ kind: 'still_stuck', choices: [{ id: 'handover', model: true }, { id: 'alone' }, { id: 'stop' }] })
    expect(k.task(id)).toMatchObject({ state: 'waiting', parts: [{ status: 'doing', attempts: 2 }, { status: 'todo' }] })
    expect(() => k.brain.decide({ taskId: id, id: q.id, choice: 'handover', modelRef: k.main })).toThrow('This is the model that is stuck')
    k.brain.decide({ taskId: id, id: q.id, choice: 'handover', modelRef: k.strong, note: 'look at the test' })
    await k.ended(id)
    k.fake.lesson = lesson
    expect(k.task(id).state).toBe('done')
    expect(p.read('one.js')).toContain("'one'")
    const taken = k.toMain().filter((b) => b.model === 'strong')
    expect(taken).toHaveLength(3)
    for (const part of ['What went wrong before', 'wrong 1', 'look at the test']) expect(k.told(taken[0])).toContain(part)
    expect(k.task(id).parts).toMatchObject([{ by: 'handover', model: 'strong' }, { by: 'alone' }])
    expect(k.task(id).modelRef, 'the main model of the task stays').toBe(k.main)
    expect(k.brain.panel(id).suggestions).toMatchObject([{ projectId: p.id, approved: false, origin: 'handover', files: ['one.js'], evidence: expect.stringContaining('passed after the hand over') }])
    expect(k.brain.learning.relevant({ id: p.id, folder: p.folder }, id, 'one.js should export its own name'), 'not used before approval').toEqual([])
    expect(k.brain.learning.progress(null).all).toMatchObject({ stepsHanded: 1 })
  })

  it('uses a rescue for a step that fails twice, in a fresh context that still knows the step', async () => {
    k.fake.forms = { submit_steps: () => planned('one') }
    k.plays(wrong('one'), shell(testOf('one')), say('Done.'), wrong('one', 1), shell(testOf('one')), say('Done.'), right('one'), shell(testOf('one')), say('Done.'), shell('node --test one.test.js'), say('Done.'))
    const { id } = start(k.helper)
    await k.ended(id)
    expect(parts(id)).toEqual([['done', 'rescue']])
    expect(k.reports()).toHaveLength(1)
    expect(k.told(k.reports()[0])).toContain('ONLY-ONE')
    const fresh = k.toMain()[6]
    expect(fresh.messages.filter((m: any) => m.role !== 'system')).toHaveLength(1)
    for (const part of ['# Your step: 1 of 1, Build one', 'The current approach is not working because']) expect(k.told(fresh)).toContain(part)
    expect(k.brain.panel(id).rescues.list).toMatchObject([{ state: 'solved', rule: 'fix_attempts' }])
    expect(k.brain.learning.progress(null).all).toMatchObject({ stepsHelped: 1 })
  })

  it('goes on with the open steps after a stop, and says when the planner fails', async () => {
    k.fake.forms = { submit_steps: () => planned('one', 'two') }
    k.plays(right('one'), shell(testOf('one')), say('Done.'), { hang: true })
    const { id } = start()
    await k.app.waitFor(() => k.task(id).parts[1]?.status === 'doing' && k.toMain().length === 4, 20_000)
    await k.brain.stop(id)
    expect(parts(id)[0]).toEqual(['done', 'alone'])
    k.plays(right('two'), shell(testOf('two')), say('Done.'), shell('node --test'), say('Done.'))
    k.brain.send({ taskId: id, modelRef: k.main, text: 'Go on.' })
    await k.ended(id)
    expect(parts(id)).toEqual([['done', 'alone'], ['done', 'alone']])
    expect(k.form('submit_steps')).toHaveLength(1)
    k.fake.forms = { submit_steps: () => ({ status: 401 }) }
    await k.brain.accept(id)
    const bad = start(), q = await k.asked(bad.id)
    expect(q).toMatchObject({ kind: 'planner', title: 'The task could not be split into steps' })
    k.brain.decide({ taskId: bad.id, id: q.id, choice: 'stop' })
    await k.ended(bad.id)
    expect(k.task(bad.id).state).toBe('stopped')
  })
})

describe('replies that are not complete', () => {
  const plain = () => { const p = k.project({}); return { p, id: k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Write a file.' }).id } }
  const big = { tool: 'write', args: { path: 'big.txt', content: 'a long text' } }

  it('never runs a tool call that the output limit cut off, says so, and lets the model go on', async () => {
    k.plays({ cutCall: big }, write('small.txt', 'x'), { cut: 'The text ends in the mid' }, say('Finished.'))
    const { p, id } = plain()
    await k.ended(id)
    expect([k.task(id).state, p.has('big.txt'), p.has('small.txt')]).toEqual(['done', false, true])
    expect(k.notes(id)[0]).toBe('The reply was cut off by the output limit. The tool call "write" was incomplete, so it did not run. Zorqel asked the model to go on in smaller pieces.')
    expect(k.notes(id)[1]).toContain('The reply was cut off by the output limit.')
    expect(k.told(k.toMain()[1])).toContain('make one tool call at a time')
  })

  it('never runs half a tool call, also when the server says that the reply is complete', async () => {
    k.plays({ badCall: big }, say('Finished.'))
    const { p, id } = plain()
    await k.ended(id)
    expect(p.has('big.txt')).toBe(false)
    expect(k.tools(id)).toEqual([])
    expect(k.notes(id)[0]).toContain('The reply had a broken tool call. The tool call "write" was incomplete, so it did not run.')
  })

  it('stops after three in a row and says what helps', async () => {
    k.plays({ cutCall: big }, { cutCall: big }, { cutCall: big })
    const { p, id } = plain()
    await k.ended(id)
    expect([k.task(id).state, p.has('big.txt')]).toEqual(['stopped', false])
    expect(k.notes(id).at(-1)).toContain('raise "Maximum output tokens"')
  })
})
