import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { brainKit, say, write } from './brain-kit'
import { all, run, solving, starter, type Kit } from './rescue-kit'

// Rescue mode with the real OpenCode and scripted models.
let k: Kit, start: ReturnType<typeof starter>
beforeAll(async () => { k = await brainKit('final-check'); k.fake.contextLength = 64_000; start = starter(k) })
afterEach(async (ctx) => k.after(ctx.task.result?.state === 'fail', ctx.task.name))
afterAll(async () => k.close())

describe('the final check', () => {
  const claim = (requirement: string, n: number, wrong: boolean) => ({ requirement, claim: `CLAIM-${n}`, test_file: `check${n}.test.js`, command: `node --test check${n}.test.js`, test_code: `import test from 'node:test'\nimport assert from 'node:assert'\nimport * as a from './a.js'\ntest('check', () => assert.equal(a.${wrong ? 'four' : 'one'}, '${wrong ? 'four' : 'one'}'))\n` })
  const text = 'Write a.js. It must export one, two and three with their own names. It must also export four with its own name. The tests must pass.'
  const answer = async (id: string, choice: string) => { const q = await k.asked(id); expect(q.kind).toBe('final_test'); k.brain.decide({ taskId: id, id: q.id, choice }); await k.app.waitFor(() => k.task(id).decision?.id !== q.id); return q }

  it('is off by default', async () => {
    k.plays(...solving)
    const { id } = start()
    await k.ended(id)
    expect([k.fake.seen.filter((s) => s.body?.model === 'helper').length, k.brain.panel(id).final]).toEqual([0, null])
  })

  it('sends only a failure that a test shows, and never a wrong claim', async () => {
    k.kit.settings.finalCheck = true
    k.fake.final = () => ({ text: JSON.stringify({ failures: [claim('It must export one, two and three with their own names', 1, false), claim('It must also export four with its own name.', 2, true), claim('It must be written in capital letters', 3, true)] }) })
    k.plays(...solving, write('a.js', `${all.concat('four').map((n) => `export const ${n} = '${n}'`).join('\n')}\n`), run, say('Done.'))
    const { p, id } = start({ text })
    const q = await answer(id, 'run')
    expect(q.code).toContain('check1.test.js')
    await answer(id, 'run')
    await k.ended(id)
    expect(k.task(id).state).toBe('done')
    expect(k.brain.panel(id).final!.claims.map((c) => c.result)).toEqual(['passed', 'failed', 'dropped'])
    const sent = k.toMain().map((b) => JSON.stringify(b)).join()
    expect(sent).toContain('It must also export four')
    expect(sent).toContain('check2.test.js')
    for (const wrong of ['CLAIM-1', 'check1.test.js', 'CLAIM-3', 'capital letters']) expect(sent, wrong).not.toContain(wrong)
    expect(k.fake.seen.filter((s) => s.body?.model === 'helper'), 'one round only').toHaveLength(1)
    expect([p.has('check1.test.js'), p.has('check2.test.js')], 'the real project is untouched').toEqual([false, false])
  })

  it('sends nothing when the claim is wrong or the user skips it', async () => {
    k.kit.settings.finalCheck = true
    k.fake.final = () => ({ text: JSON.stringify({ failures: [claim('It must export one, two and three', 1, false), claim('It must also export four', 2, true)] }) })
    k.plays(...solving)
    const { id } = start({ text })
    await answer(id, 'run'); await answer(id, 'skip')
    await k.ended(id)
    expect(k.toMain()).toHaveLength(3)
    expect(k.brain.panel(id).final!.claims.map((c) => c.result)).toEqual(['passed', 'skipped'])
  })
})
