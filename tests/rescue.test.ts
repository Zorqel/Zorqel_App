import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { brainKit, read, say, write } from './brain-kit'
import { all, failing, files, rescuesOf, run, solving, starter, TEST, troublesOf, version, type Kit } from './rescue-kit'

// Rescue mode with the real OpenCode and scripted models.
let k: Kit, start: ReturnType<typeof starter>, rescues: ReturnType<typeof rescuesOf>, troubles: ReturnType<typeof troublesOf>
beforeAll(async () => { k = await brainKit('rescue'); k.fake.contextLength = 64_000; start = starter(k); rescues = rescuesOf(k); troubles = troublesOf(k) })
afterEach(async (ctx) => k.after(ctx.task.result?.state === 'fail', ctx.task.name))
afterAll(async () => k.close())

describe('a model that makes progress', () => {
  it('works through a normal task without one call to the rescue model', async () => {
    k.plays(read('a.test.js'), version('v1'), run, version('v2', 'one'), run, version('v3', 'one', 'two'), run, version('v4', ...all), run, say('Done.'))
    const { id } = start()
    await k.ended(id)
    expect([k.task(id).state, k.reports().length, k.fake.seen.filter((s) => s.body?.model === 'helper').length]).toEqual(['done', 0, 0])
    expect([rescues(id), troubles(id), k.task(id).phase]).toEqual([[], [], null])
    expect(k.brain.learning.progress(null).all).toMatchObject({ rescues: 0 })
  })

  it('does not count slow replies, lost connections, cut-off replies or broken tool calls as stuck', async () => {
    k.kit.settings = { ...k.kit.settings, idleMinutes: 0.5 }
    k.plays({ drop: true }, { cutCall: { tool: 'write', args: { path: 'big.txt', content: 'x' } } }, { badCall: { tool: 'write', args: { path: 'big.txt', content: 'x' } } }, { status: 500 }, ...solving)
    const { id } = start()
    await k.ended(id)
    expect([k.task(id).state, k.reports().length, troubles(id)]).toEqual(['done', 0, []])
  })

  it('does not nag about tests when a task has none, or when the model asks the user something', async () => {
    k.plays(write('b.txt', 'x'), say('Done.'))
    const one = start({ files: {}, text: 'Write b.txt.' })
    await k.ended(one.id)
    k.plays(version('v1'), say('Shall I also change the tests?'))
    const two = start()
    await k.ended(two.id)
    expect([k.task(one.id).state, k.task(two.id).state, k.reports().length, k.toMain().length]).toEqual(['done', 'done', 0, 4])
  })
})

describe('one rescue', () => {
  it('sends one report and one message, and starts fresh without the failed attempts', async () => {
    k.plays(...failing, ...solving)
    const { id } = start()
    await k.ended(id)
    expect([k.task(id).state, k.task(id).phase]).toEqual(['done', 'solved'])
    expect(k.reports(), 'one request').toHaveLength(1)
    const [request] = k.reports(), report = k.told(request)
    expect(request.model).toBe('helper')
    expect(request.tools ?? [], 'the rescue model has no tools').toEqual([])
    for (const part of ['The tests must pass', `"${TEST}" still fails after 3 different fix attempts`, 'exports one', 'OLD-TRY-1', 'OLD-TRY-3', '3 failures', 'File a.js', 'File a.test.js']) expect(report, part).toContain(part)
    const fresh = k.toMain()[failing.length]
    expect(fresh.messages.filter((m: any) => m.role !== 'system'), 'a new conversation with one message').toHaveLength(1)
    const told = k.told(fresh)
    for (const part of ['# The task', 'The tests must pass', 'Fails now', 'The current approach is not working because the loop starts', 'Keep ', 'Stop doing this:', 'Try this: Correct the start of the loop.', 'First step: Open the file', `It is solved when "${TEST}" passes`]) expect(told, part).toContain(part)
    for (const old of ['OLD-TRY-1', 'OLD-TRY-2', 'wrong first']) expect(JSON.stringify(fresh.messages), old).not.toContain(old)
    expect(told, 'the file as it is now').toContain('OLD-TRY-3')
    expect(k.toMain().filter((b) => JSON.stringify(b).includes('The current approach is not working')).every((b) => JSON.stringify(b).split('The current approach is not working').length === 2), 'the message came once').toBe(true)
    expect(rescues(id)).toMatchObject([{ state: 'solved', rule: 'fix_attempts', model: 'helper', problem: TEST, answer: { cause: 'The loop starts at the wrong index' }, cost: { tokens: 120, local: true } }])
    expect(rescues(id)[0]!.report).toBe(report)
    expect(told).toContain(rescues(id)[0]!.message)
    expect(k.brain.panel(id).suggestions).toMatchObject([{ origin: 'rescue', approved: false }])
    expect(k.brain.learning.progress(null).all).toMatchObject({ rescues: 1, rescued: 1 })
  })

  it('never lets the rescue model touch anything, whatever it answers', async () => {
    k.plays(...failing, ...solving)
    k.fake.rescue = () => ({ calls: [{ tool: 'write', args: { path: 'hacked.txt', content: 'x' } }, { tool: 'shell', args: { command: 'echo x > hacked.txt' } }] })
    const { p, id } = start()
    await k.ended(id)
    expect(p.has('hacked.txt')).toBe(false)
    expect(rescues(id)).toMatchObject([{ state: 'failed', message: '' }])
    expect(k.notes(id).join('\n')).toContain('could not be asked')
    expect(k.told(k.toMain()[failing.length]), 'it goes on in the same conversation').toContain('try a different approach')
    expect(k.task(id).state).toBe('done')
  })

  it('leaves secrets out of the report', async () => {
    const key = 'sk-abcdefghijklmnopqrstuvwx'
    k.plays(write('a.js', `export const one = '${key}'\n`), run, ...failing.slice(2), ...solving)
    const { id } = start({ files: { ...files, '.env': 'TOKEN=topsecret\n' } })
    await k.ended(id)
    expect(k.reports()).toHaveLength(1)
    expect(k.told(k.reports()[0])).not.toMatch(/sk-abc|topsecret/)
  })

  it('goes back to the version with the best test result when the tests are worse now, and the user can take that back', async () => {
    k.plays(version('BEST', 'one', 'two'), run, version('worse 1'), run, version('worse 2'), run, version('worse 3'), run, version('right', ...all), run, say('Done.'))
    const { p, id } = start()
    await k.app.waitFor(() => rescues(id)[0]?.state === 'trying', 20_000)
    expect(k.told(k.reports()[0])).toContain('Zorqel put the files back to the version with the best test result (1 failure)')
    await k.ended(id)
    expect(k.told(k.toMain()[8])).toContain('BEST')
    expect(rescues(id)[0]!.restored).toEqual({ files: ['a.js'], taken: false })
    expect((await k.brain.takeBack({ taskId: id, rescueId: rescues(id)[0]!.id })).kept, 'the model changed it after that, so it stays').toEqual(['a.js'])
    expect(p.read('a.js')).toContain('right')
    // Without a change after the restore, the version before comes back.
    await k.brain.accept(id)
    k.plays(version('BEST', 'one', 'two'), run, version('worse 1'), run, version('worse 2'), run, version('worse 3'), run, { hang: true })
    const b = start()
    await k.app.waitFor(() => rescues(b.id)[0]?.state === 'trying' && k.toMain().length > 18, 20_000)
    await k.brain.stop(b.id)
    expect(b.p.read('a.js')).toContain('BEST')
    expect((await k.brain.takeBack({ taskId: b.id, rescueId: rescues(b.id)[0]!.id })).restored).toEqual(['a.js'])
    expect(b.p.read('a.js')).toContain('worse 3')
    await k.brain.undo({ taskId: b.id, files: null, force: [] })
    expect(b.p.has('a.js')).toBe(false)
  })
})
