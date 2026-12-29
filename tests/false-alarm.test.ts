import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { brainKit, say, shell, write } from './brain-kit'
import { rescuesOf, troublesOf, type Kit } from './rescue-kit'

// The owner's MiniVault task: all tests passed, and Zorqel still called the model stuck. PowerShell reports exit code 1 when a
// program writes to the error stream and the command has 2>&1. Python's unittest always writes there.
let k: Kit
beforeAll(async () => { k = await brainKit('false-alarm'); k.fake.contextLength = 64_000 })
afterEach(async (ctx) => k.after(ctx.task.result?.state === 'fail', ctx.task.name))
afterAll(async () => k.close())

const EXACT = 'python -m unittest discover -s tests -v 2>&1', PIPED = `${EXACT} | Out-String`, PRINTED = 'python -m unittest discover -s tests 2>$null; Write-Host "TESTS EXIT CODE: $LASTEXITCODE"'
const files = { 'tests/test_a.py': "import sys, os, unittest\nsys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))\nimport a\nclass T(unittest.TestCase):\n    def test_one(self): self.assertEqual(a.one, 1)\n    def test_two(self): self.assertEqual(a.two, 2)\n" }
const wrong = write('a.py', 'one = 1\ntwo = 5\n'), right = write('a.py', 'one = 1\ntwo = 2\n')
const start = (text = 'Write a.py. Run the full test suite and show its real output.') => { const p = k.project(files); return { p, id: k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: k.helper, text }).id } }

describe('tests that pass', () => {
  it('ends the owner\'s task without a rescue, although PowerShell says exit code 1 and the commands differ', async () => {
    k.plays(wrong, shell(EXACT), right, shell(PIPED), say('All tests pass.'), shell(PRINTED), say('They pass.'), say('They really pass.'))
    const { id } = start()
    await k.ended(id)
    expect([k.task(id).state, k.reports().length, rescuesOf(k)(id), troublesOf(k)(id)]).toEqual(['done', 0, [], []])
    expect(k.brain.panel(id).verified).toMatchObject({ ok: true })
    expect(k.toMain(), 'and without one needless question').toHaveLength(5)
    expect(k.tools(id).map((t) => t.status)).toEqual(['done', 'failed', 'done', 'done'])
  })
  it('is told to the model at once, with the reason for the exit code', async () => {
    // The app removes 2>&1 at the end of a command. Before a pipe it stays.
    k.plays(right, shell(`${EXACT} | Select-Object -Last 40`), say('Done.'))
    const { id } = start()
    await k.ended(id)
    const [, run] = k.tools(id)
    expect(run!.output, 'the tests really ran in PowerShell').toContain('NativeCommandError')
    expect([run!.status, run!.exit]).toEqual(['done', undefined])
    expect(JSON.stringify(k.toMain()[2].messages)).toContain('Only Windows PowerShell reported exit code 1')
    expect(k.toMain()).toHaveLength(3)
  })

  it('are run again by Zorqel at once, when the model only says that it fixed the problem', async () => {
    k.plays(wrong, shell(EXACT), right, say('Fixed.'), say('Really fixed.'))
    const { id } = start()
    await k.ended(id)
    expect([k.task(id).state, k.reports().length]).toEqual(['done', 0])
    expect(k.toMain()).toHaveLength(4)
    expect(k.tools(id).at(-1)).toMatchObject({ by: 'zorqel', target: 'python -m unittest discover -s tests', status: 'done' })
    expect(k.brain.panel(id).verified).toMatchObject({ ok: true })
  })
})

describe('tests that fail', () => {
  it('are still noticed, also behind a pipe or a printed exit code', async () => {
    k.plays(wrong, shell(PIPED), say('All tests pass.'), shell(PRINTED), say('They pass.'), right, shell(PIPED), say('Now they pass.'))
    const { id } = start()
    await k.ended(id)
    expect(k.reports()).toHaveLength(1)
    expect(rescuesOf(k)(id)).toMatchObject([{ rule: 'unfinished', state: 'solved', problem: 'python -m unittest discover -s tests' }])
    expect(k.told(k.reports()[0])).toContain('AssertionError: 5 != 2')
  })

  it('reach the rescue model only with the error of the present files', async () => {
    const other = write('a.py', 'one = 7\ntwo = 2\n')
    k.plays(wrong, shell(EXACT), other, say('Fixed.'), say('Really fixed.'), right, shell(EXACT), say('Done.'))
    const { id } = start()
    await k.ended(id)
    const report = k.told(k.reports()[0]), failing = report.slice(report.indexOf('## What fails'), report.indexOf('## What was tried'))
    expect(failing).toContain('7 != 1')
    expect(failing, 'this one was solved before').not.toContain('5 != 2')
    const fresh = k.told(k.toMain()[5])
    expect(fresh).toContain('7 != 1')
    expect(fresh).not.toContain('5 != 2')
    expect(k.task(id).state).toBe('done')
  })
})
