import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { brainKit, say, shell, write } from './brain-kit'
import { all, files, rescuesOf, run, starter, troublesOf, version, type Kit } from './rescue-kit'

// Ordinary use that must not look like a stuck model, with the real OpenCode and PowerShell.
let k: Kit, start: ReturnType<typeof starter>
beforeAll(async () => { k = await brainKit('everyday'); k.fake.contextLength = 64_000; start = starter(k) })
afterEach(async (ctx) => k.after(ctx.task.result?.state === 'fail', ctx.task.name))
afterAll(async () => k.close())
const calm = (id: string) => expect([k.task(id).state, k.reports().length, rescuesOf(k)(id).length, troublesOf(k)(id)]).toEqual(['done', 0, 0, []])
const follow = async (id: string, text: string) => { k.fake.seen.length = 0; k.brain.send({ taskId: id, modelRef: k.main, rescueRef: k.helper, text }); await k.ended(id) }

describe('a follow-up in the same task', () => {
  it('answers a question without being sent back to the tests', async () => {
    k.plays(version('v1'), run, say('It still fails. Shall I go on?'))
    const { id } = start()
    await k.ended(id)
    k.plays(say('The names in a.js are wrong, so the test fails.'))
    await follow(id, 'Why does it fail?')
    calm(id)
    expect(k.toMain()).toHaveLength(1)
  })

  it('may say that the tests pass, when they did before and nothing changed', async () => {
    k.plays(version('ok', ...all), run, say('All tests pass.'))
    const { id } = start()
    await k.ended(id)
    k.plays(say('Yes, all tests pass.'))
    await follow(id, 'Do the tests pass?')
    calm(id)
    expect(k.toMain()).toHaveLength(1)
  })
})

describe('commands', () => {
  it('a build that writes progress to the error stream is no failure', async () => {
    const build = 'npm run build 2>&1'
    k.plays(write('b.txt', '1'), shell(build), write('b.txt', '2'), shell(build), write('b.txt', '3'), shell(build), write('b.txt', '4'), shell(build), say('Built.'))
    const { id } = start({ files: { 'package.json': '{"scripts":{"build":"node build.js"}}', 'build.js': "console.error('compiling...'); console.log('done')" }, text: 'Write b.txt and build.' })
    await k.ended(id)
    calm(id)
    expect(k.tools(id).filter((t) => t.tool === 'shell').map((t) => [t.status, t.exit])).toEqual(Array(4).fill(['done', 0]))
  })

  it('a build that fails is still a failure', async () => {
    k.plays(shell('npm run build 2>&1'), say('It fails.'))
    const { id } = start({ files: { 'package.json': '{"scripts":{"build":"node build.js"}}', 'build.js': "console.error('Error: broken'); process.exit(3)" }, text: 'Build it.' })
    await k.ended(id)
    expect(k.tools(id)[0]).toMatchObject({ status: 'failed', output: expect.stringContaining('Error: broken') })
  })

  it('output that goes into a file still goes there', async () => {
    k.plays(shell('node -e "console.error(\'to the file\')" > out.txt 2>&1'), say('Done.'))
    const { p, id } = start({ files: {}, text: 'Write the output to a file.' })
    await k.ended(id)
    expect(p.has('out.txt')).toBe(true)
  })
})

describe('finishing', () => {
  it('Zorqel runs a test again itself, instead of sending the model back, when only the files changed since', async () => {
    k.plays(version('ok', ...all), run, version('better', ...all), say('Done.'))
    const { id } = start()
    await k.ended(id)
    calm(id)
    expect(k.toMain()).toHaveLength(4)
    expect(k.tools(id).at(-1)).toMatchObject({ by: 'zorqel', status: 'done' })
    expect(k.brain.panel(id).verified).toMatchObject({ ok: true })
  })

  it('but not without permission, when every command must be asked for', async () => {
    k.plays(version('ok', ...all), run, version('better', ...all), say('Done.'), say('Shall I run the tests?'))
    const p = k.project(files)
    k.brain.updateProject({ id: p.id, shell: 'ask' })
    const { id } = k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: k.helper, text: 'Write a.js. The tests must pass.' })
    await k.app.waitFor(() => k.tools(id).some((t) => t.ask), 20_000)
    k.brain.reply({ id: k.tools(id).find((t) => t.ask)!.ask!.id, decision: 'once' })
    await k.ended(id)
    expect(k.tools(id).filter((t) => t.by === 'zorqel')).toEqual([])
    expect(k.told(k.toMain()[4])).toContain('has to run again')
  })

  it('does not ask for tests that the user does not want', async () => {
    k.plays(version('v1'), say('Done.'))
    const { id } = start({ text: 'Write a.js. Do not run the tests, I do that myself.' })
    await k.ended(id)
    calm(id)
    expect(k.toMain()).toHaveLength(2)
  })

  it('counts as verified when a test tool was missing and another one passed', async () => {
    k.plays(version('ok', ...all), shell('python -m pytest_not_there test'), run, say('Done.'))
    const { id } = start()
    await k.ended(id)
    expect(k.brain.panel(id).verified).toMatchObject({ ok: true })
  })
})

it('a note is about the hard problem, and not about the first slip', async () => {
  let asked = ''
  const lesson = k.fake.lesson
  k.plays(write('a.js', 'syntax error here\n'), run, version('HARD', 'one', 'two'), run, version('ok', ...all), run, say('Done.'))
  const { id } = start()
  await k.ended(id)
  asked = JSON.stringify(k.fake.seen.find((s) => String(s.body?.messages?.[0]?.content).startsWith('You write one short note'))?.body.messages)
  k.fake.lesson = lesson
  expect(asked).toContain('wrong HARD')
  expect(asked).not.toContain('SyntaxError')
})

it('exports the whole task, without secrets', async () => {
  k.plays(write('b.txt', 'key sk-abcdefghijklmnopqrstuvwx\n'), shell('echo hello'), say('I wrote `b.txt`.'))
  const { id } = start({ files: {}, text: 'Write b.txt.' })
  await k.ended(id)
  const text = k.brain.toMarkdown(id)
  for (const part of ['# Write b.txt.', '## You,', 'I wrote `b.txt`.', 'echo hello', 'hello', 'b.txt: added', '## Calls', 'secret removed by Zorqel']) expect(text, part).toContain(part)
  expect(text).not.toContain('sk-abc')
})

describe('tests that Zorqel must recognise', () => {
  it('a script that prints its own results is a test run, so nobody asks for one', async () => {
    const p = k.project({ 'app.py': 'x = 1\n' })
    k.plays(write('test_app.py', 'from app import x\nprint("PASS  one" if x == 2 else "FAIL  one")\nprint("PASS  two")\nraise SystemExit(x != 2)\n'), write('app.py', 'x = 2\n'), shell("$env:MODE='test'; python test_app.py"), say('All tests pass.'))
    const id = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Set x to 2 and add tests.' }).id
    await k.ended(id)
    expect([k.task(id).state, k.toMain().length, k.brain.panel(id).verified?.ok]).toEqual(['done', 4, true])
  })

  it('is not asked for tests because a question of the model spoke of them', async () => {
    const p = k.project({})
    k.plays({ tool: 'ask_user', args: { question: 'My test sandbox blocks this. What now?', options: [{ label: 'Leave it', why: 'a' }, { label: 'Other', why: 'b' }], recommended: 1 } } as never, write('app.py', 'x = 1\n'), say('Done.'))
    const id = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Make a page.' }).id, d = await k.asked(id)
    k.brain.decide({ taskId: id, id: d.id, choice: 'answer', answers: ['Leave it'] })
    await k.ended(id)
    expect([k.task(id).state, k.toMain().length]).toEqual(['done', 3])
  })

  it('does not ask for ever when it cannot recognise a test', async () => {
    const p = k.project({ 'test_app.py': 'x = 1\n' })
    k.kit.settings.unfinished = 5
    k.plays(write('app.py', 'x = 1\n'), ...Array.from({ length: 9 }, () => say('It works.')))
    const id = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Set x.' }).id
    await k.ended(id)
    expect([k.task(id).state, k.toMain().length]).toEqual(['done', 4])
    expect(k.notes(id).at(-1)).toContain('could not recognise a test run')
    expect(k.brain.panel(id).verified?.ok).not.toBe(true)
  })
})
