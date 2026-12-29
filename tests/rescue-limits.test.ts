import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { brainKit, read, say, shell } from './brain-kit'
import { advice } from './fake-server'
import { all, failing, files, rescuesOf, run, solving, starter, version, type Kit } from './rescue-kit'

// Rescue mode with the real OpenCode and scripted models.
let k: Kit, start: ReturnType<typeof starter>, rescues: ReturnType<typeof rescuesOf>
beforeAll(async () => { k = await brainKit('rescue-limits'); k.fake.contextLength = 64_000; start = starter(k); rescues = rescuesOf(k) })
afterEach(async (ctx) => k.after(ctx.task.result?.state === 'fail', ctx.task.name))
afterAll(async () => k.close())

describe('limits and choices', () => {
  const again = (n: number) => [version(`x${n}`), run, version(`x${n}a`), run, version(`x${n}b`), run, version(`x${n}c`), run]

  it('allows one more request with the failed advice, and then asks the user, who can hand over', async () => {
    k.kit.settings.fixAttempts = 1 // One fix that fails is enough here, so the test needs fewer runs.
    const short = [failing, again(1), again(2)].flatMap((list) => list.slice(0, 4))
    k.fake.rescue = (b) => advice(k.told(b).includes('Earlier advice') ? { approach: 'SECOND-IDEA' } : { approach: 'FIRST-IDEA' })
    k.plays(...short, (b) => { expect(b.model).toBe('strong'); return version('right', ...all) }, run, say('Solved it.'), (b) => { expect(b.model).toBe('small-model.gguf'); return run }, say('Done.'))
    const { id } = start(), q = await k.asked(id)
    expect(k.reports()).toHaveLength(2)
    expect(k.told(k.reports()[1])).toContain('FIRST-IDEA')
    expect(q).toMatchObject({ kind: 'still_stuck', choices: [{ id: 'handover', model: true }, { id: 'alone' }, { id: 'stop' }] })
    expect(k.task(id)).toMatchObject({ state: 'waiting', phase: 'stuck' })
    k.brain.decide({ taskId: id, id: q.id, choice: 'handover', modelRef: k.strong, note: 'look at the names' })
    await k.ended(id)
    expect(k.task(id).state).toBe('done')
    const strong = k.toMain().filter((b) => b.model === 'strong')
    expect(k.told(strong[0])).toMatch(/Solve only this problem[\s\S]*look at the names/)
    expect(k.told(k.toMain().at(-1))).toContain('Another model solved the problem')
    expect(k.brain.panel(id).suggestions).toMatchObject([{ origin: 'handover' }])
    expect(k.reports(), 'still two').toHaveLength(2)
  })

  it('never makes more rescues in a task than allowed, also not by hand', async () => {
    k.kit.settings.rescues = 1
    k.plays(...failing, ...again(1), { hang: true })
    const { id } = start(), q = await k.asked(id)
    expect(k.reports()).toHaveLength(1)
    expect(q.text).toContain('The limit of 1 rescue for this task is reached')
    k.brain.decide({ taskId: id, id: q.id, choice: 'alone', note: 'KEEP-GOING' })
    await k.app.waitFor(() => JSON.stringify(k.toMain().at(-1)).includes('KEEP-GOING'), 15_000)
    expect(() => k.brain.askNow(id)).toThrow('The limit of 1 rescue')
  })

  it('stops at the spending limit without a call, and the local model goes on', async () => {
    k.kit.settings.taskUsd = 0.0001
    k.plays(...failing, ...solving)
    const p = k.project(files)
    k.brain.consent({ projectId: p.id, connectionId: k.app.connections.model(k.cloud).connectionId })
    const { id } = k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: k.cloud, text: 'Write a.js. The tests must pass.' })
    await k.ended(id)
    expect([k.reports().length, k.task(id).state]).toEqual([0, 'done'])
    expect(k.notes(id).join('\n')).toContain('The spending limit for this task')
    expect(rescues(id)).toMatchObject([{ state: 'failed' }])
  })

  it('asks the user first when they want that, and offers the better version', async () => {
    k.kit.settings.rescueAuto = false
    k.plays(version('BEST', 'one', 'two'), run, version('worse 1'), run, version('worse 2'), run, version('worse 3'), run, ...solving)
    const { p, id } = start(), q = await k.asked(id)
    expect([k.reports().length, q.kind, q.choices.map((c) => c.id)]).toEqual([0, 'stuck', ['ask', 'restore', 'alone', 'stop']])
    expect(p.read('a.js'), 'nothing was restored without asking').toContain('worse 3')
    k.brain.decide({ taskId: id, id: q.id, choice: 'restore' })
    await k.ended(id)
    expect(k.told(k.toMain()[8])).toContain('BEST')
    expect(k.reports()).toHaveLength(1)
  })

  it('gives one hint without a rescue model, and then asks the user', async () => {
    k.plays(...Array(6).fill(read('a.test.js')))
    const { id } = start({ rescue: null }), q = await k.asked(id)
    expect(k.told(k.toMain().at(-1))).toContain('Do not repeat it')
    expect(q.kind).toBe('still_stuck')
    k.brain.decide({ taskId: id, id: q.id, choice: 'stop' })
    await k.ended(id)
    expect(k.task(id).state).toBe('stopped')
  })

  it('asks at once when the user presses the button, after the running step is finished', async () => {
    k.plays(shell('node -e "setTimeout(() => console.log(\'STEP-RAN\'), 1500)"'), ...solving)
    const { id } = start({ text: 'Write a.js, so that a.test.js passes.' })
    await k.app.waitFor(() => k.tools(id).some((t) => t.status === 'running'), 15_000)
    k.brain.askNow(id)
    expect(k.task(id).pausing, 'the screen can say why nothing happens yet').toBe(true)
    await k.ended(id)
    expect(k.task(id).pausing).toBe(false)
    expect(k.told(k.reports()[0]), 'files that the task names').toContain('File a.test.js')
    expect(k.tools(id)[0]).toMatchObject({ status: 'done', output: expect.stringContaining('STEP-RAN') })
    expect(rescues(id)).toMatchObject([{ rule: 'manual' }])
    expect(k.reports()).toHaveLength(1)
  })

  it('stops at once while the rescue model answers', async () => {
    k.plays(...failing)
    k.fake.rescue = () => ({ hang: true })
    const { id } = start()
    await k.app.waitFor(() => k.reports().length === 1, 20_000)
    const began = Date.now()
    await k.brain.stop(id)
    expect(Date.now() - began).toBeLessThan(2000)
    expect([k.task(id).state, rescues(id)[0]!.state]).toEqual(['stopped', 'open'])
  })
})
