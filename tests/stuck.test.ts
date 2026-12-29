import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { brainKit, read, say, shell, write } from './brain-kit'
import type { Play } from './fake-server'
import { rescuesOf, run, solving, starter, troublesOf, version, type Kit } from './rescue-kit'

// Rescue mode with the real OpenCode and scripted models.
let k: Kit, start: ReturnType<typeof starter>, rescues: ReturnType<typeof rescuesOf>, troubles: ReturnType<typeof troublesOf>
beforeAll(async () => { k = await brainKit('stuck'); k.fake.contextLength = 64_000; start = starter(k); rescues = rescuesOf(k); troubles = troublesOf(k) })
afterEach(async (ctx) => k.after(ctx.task.result?.state === 'fail', ctx.task.name))
afterAll(async () => k.close())

describe('signs of a stuck model', () => {
  const find = async (plays: Play[], rule: string, o: Parameters<ReturnType<typeof starter>>[0] = {}) => {
    k.plays(...plays, ...solving)
    const { id } = start(o)
    await k.ended(id)
    expect(troubles(id)).toContain(rule)
    expect(k.reports(), rule).toHaveLength(1)
    expect(rescues(id)[0]).toMatchObject({ rule, state: 'solved' })
    return id
  }
  it('the same call three times', async () => { const id = await find([read('a.test.js'), read('a.test.js'), read('a.test.js')], 'loop'); expect(k.tools(id).slice(0, 3).map((t) => t.status)).toEqual(['done', 'done', 'held']) })
  it('the same error three times', async () => { await find([shell('node missing.js'), write('b.txt', '1'), shell('node missing.js'), write('b.txt', '2'), shell('node missing.js')], 'same_error') })
  it('finished twice without the required tests', async () => {
    await find([version('v1'), say('Done.'), say('It is really done.')], 'unfinished')
    expect(k.told(k.toMain()[2])).toContain('You are not finished yet. No test has run in this task.')
  })
  it('finished twice while a test fails', async () => { await find([version('v1'), run, say('Done.'), say('Done.')], 'unfinished') })
  it('thinking without an action, but only when it happens again after the thinking was given back', async () => {
    k.kit.settings.thinkingTokens = 1000
    await find([{ ponder: 2000, name: 'first' }, { ponder: 2000, name: 'second' }], 'endless_thinking')
    expect(k.told(k.toMain()[1])).toContain('IDEA-first-0:')
    expect(JSON.stringify(k.toMain()[2].messages), 'old thinking does not reach the fresh conversation').not.toMatch(/IDEA-(first|second)/)
  })
  it('its own time without progress, while it only thinks and reads', async () => {
    k.kit.settings.idleMinutes = 0.05 // Three seconds, so the test does not take ten minutes.
    const id = await find([read('a.test.js'), { ponder: 2000 }], 'no_progress')
    expect(k.brain.panel(id).troubles[0]!.found).toContain('without a useful file change or a better test result')
  })
  it('report_stuck, but only after something was tried', async () => {
    const stuck = { tool: 'report_stuck', args: { reason: 'WORDS-OF-THE-MODEL' } }
    const id = await find([stuck, version('v1'), run, stuck], 'reported')
    expect(k.tools(id)[0]!.output).toContain('Not accepted yet')
    expect(k.told(k.reports()[0]), 'the facts come from the records').not.toContain('WORDS-OF-THE-MODEL')
  })
})
