import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { ProjectReader } from '../src/main/brain/reader'
import { failureCount, isTest } from '../src/main/brain/runs'
import { TroubleDetector, unknownPackages, unsupportedClaims } from '../src/main/brain/trouble'
import { BRAIN_DEFAULTS } from '../src/shared/brain'

let d: TroubleDetector, time: number
beforeEach(() => { time = 0; d = new TroubleDetector(() => BRAIN_DEFAULTS, () => time) })
const sh = (command: string) => ({ command })

/** A new state of the files each time, unless one is given. */
let n = 0
const edit = (state = `s${++n}`) => { d.changed(state); return state }
const fails = (out: string, state: string) => d.result('shell', sh('npm test'), false, out, state)

describe('signs of a stuck model', () => {
  it('catches the same call three times, whatever the order of its fields', () => {
    expect(d.call('read', { path: 'a', from: 1 })).toBeNull()
    expect(d.call('read', { from: 1, path: 'a' })).toBeNull()
    expect(d.call('read', { path: 'b' })).toBeNull()
    expect(d.call('read', { path: 'a', from: 1 })).toMatchObject({ rule: 'loop' })
  })

  it('does not call it a loop to run the tests again after each change', () => {
    for (let i = 0; i < 6; i++) { expect(d.call('shell', sh('npm test'))).toBeNull(); edit() }
  })

  it('does catch the same edit made again and again', () => {
    for (let i = 0; i < 2; i++) { expect(d.call('edit', { path: 'a', oldString: 'x' })).toBeNull(); edit() }
    expect(d.call('edit', { path: 'a', oldString: 'x' })).toMatchObject({ rule: 'loop' })
  })

  it('catches the same error three times, although times differ', () => {
    const out = (ms: number) => `✖ adds (${ms}.123ms)\nExpected 1, got 2\nℹ duration_ms ${ms}.5`
    for (const ms of [5, 71]) expect(fails(out(ms), edit())).toBeNull()
    expect(fails(out(9), edit())).toMatchObject({ rule: 'same_error', command: 'npm test', evidence: expect.stringContaining('Expected 1') })
  })

  it('catches three different fixes that do not help, and does not count a run without a change', () => {
    expect(fails('ℹ fail 2 a', 'start')).toBeNull()
    expect(fails('ℹ fail 2 b', 'start')).toBeNull()
    expect(fails('ℹ fail 2 c', edit())).toBeNull()
    expect(fails('ℹ fail 2 d', edit())).toBeNull()
    expect(fails('ℹ fail 2 e', edit())).toMatchObject({ rule: 'fix_attempts', found: '"npm test" still fails after 3 different fix attempts.' })
  })

  it('sees fewer failures and newly passing tests as progress, which resets the counters', () => {
    for (const x of [6, 5, 4, 3, 2, 1]) expect(fails(`ℹ fail ${x}`, edit())).toBeNull()
    for (const x of [1, 2, 3, 4, 5]) expect(fails(`ℹ pass ${x}\nℹ fail 1`, edit())).toBeNull()
    expect(fails('ℹ pass 5\nℹ fail 1 x', edit())).toBeNull()
    expect(fails('ℹ pass 5\nℹ fail 1 y', edit())).toBeNull()
    expect(fails('ℹ pass 5\nℹ fail 1 z', edit()), 'then three without progress').toMatchObject({ rule: 'fix_attempts' })
  })

  it('counts ten minutes of its own work, but not waiting, and a useful change begins again', () => {
    const work = (minutes: number, tokens = 3000) => { for (let i = 0; i < minutes * 12; i++) { d.beat(tokens * 4 / 12); time += 5000 } }
    work(9); expect(d.stalled()).toBeNull()
    d.rest(); time += 3_600_000; d.beat(1)
    expect(d.stalled(), 'an hour of commands, reading or waiting for the user').toBeNull()
    edit(); work(9.9); expect(d.stalled()).toBeNull()
    work(0.3); expect(d.stalled()).toMatchObject({ rule: 'no_progress', found: 'The model worked for 10 minutes without a useful file change or a better test result.' })
    work(8); d.changed('old'); d.changed('new'); work(5); d.changed('old'); work(5.2)
    expect(d.stalled(), 'going back to an old version is no progress').toMatchObject({ rule: 'no_progress' })
  })

  it('does not call a slow server stuck', () => {
    for (let i = 0; i < 400; i++) { d.beat(4); time += 9000 }
    expect(d.stalled(), 'an hour, but only 400 tokens').toBeNull()
  })

  it('catches long thinking by size and by time, and an action resets it', () => {
    d = new TroubleDetector(() => ({ ...BRAIN_DEFAULTS, thinkingTokens: 20_000, thinkingMinutes: 10 }), () => time)
    d.reasoning(4 * 19_000); expect(d.overthinking()).toBeNull()
    d.acted(); d.reasoning(4 * 2_000); expect(d.overthinking()).toBeNull()
    d.reasoning(4 * 18_500); expect(d.overthinking()).toMatchObject({ rule: 'endless_thinking' })
    d.reasoning(10); time = 9 * 60_000; expect(d.overthinking()).toBeNull()
    time = 10 * 60_000; expect(d.overthinking()).toMatchObject({ rule: 'endless_thinking' })
  })

  it('gives hard tasks on a slow model enough room, but not more than the context has', () => {
    d.reasoning(4 * 50_000, 'x'); time = 20 * 60_000
    expect(d.overthinking(), '50,000 tokens in 20 minutes are fine').toBeNull()
    expect(d.overthinking(40_000)).toMatchObject({ rule: 'endless_thinking' })
  })

  it('notices thinking that repeats itself, long before a limit, and nothing else', () => {
    const block = 'Wait, maybe the log should hold the length first. But then a torn write looks valid. Let me think about the checksum again, because it decides whether the last record counts after a crash or not at all. So the length goes first. '
    for (let i = 0; i < 3; i++) d.reasoning(block.length, block)
    expect(d.overthinking()).toBeNull()
    for (let i = 0; i < 4; i++) d.reasoning(block.length, block)
    expect(d.overthinking()!.found).toContain('repeats itself')
    for (let i = 0; i < 400; i++) { const t = `Case ${i}: the writer stops after byte ${i * 7}, so record ${i} is dropped and the ones before it stay. `; d.reasoning(t.length, t) }
    expect(d.overthinking()).toBeNull()
  })

  it('reads failure counts of common tools, and does not trust exit code 0 alone', () => {
    for (const [text, n] of [['ℹ pass 1\nℹ fail 3', 3], ['Tests  2 failed | 5 passed (7)', 2], ['== 4 failed, 1 passed in 0.1s ==', 4], ['FAILED (failures=2)', 2], ['Found 7 errors in 2 files.', 7], ['Tests: 1 failed, 3 passed', 1], ['all good', null], ['ℹ fail 0', 0]] as const) expect(failureCount(text), text).toBe(n)
    d.result('shell', sh('npm test || true'), true, 'Tests  2 failed | 5 passed', 'x')
    expect(d.testsPassed).toBe(false)
    d.result('shell', sh('npm test'), true, 'ℹ fail 0', 'x')
    expect(d.testsPassed).toBe(true)
    d.changed('y')
    expect(d.testsPassed).toBe(false)
    expect([isTest('node --test'), isTest('pytest -q'), isTest('cat latest.txt')]).toEqual([true, true, false])
  })
})

describe('claims that can be checked', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'zorqel-claims-'))
  mkdirSync(path.join(folder, 'src')); mkdirSync(path.join(folder, 'node_modules/installed'), { recursive: true })
  writeFileSync(path.join(folder, 'src/cart.js'), 'export function total(items) {}\n')
  writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: 'me', dependencies: { listed: '1' }, devDependencies: { '@scope/pkg': '1' } }))
  afterAll(() => rmSync(folder, { recursive: true, force: true }))
  const check = (text: string, ran = false, passed = false) => unsupportedClaims(text, { testsRan: ran, testsPassed: passed }, new ProjectReader(folder), ['src/cart.js', 'package.json'], ['old.js'])

  it('notices a claim of passing tests that no run supports', () => {
    for (const t of ['All tests pass now.', 'I fixed it and the tests passed.', 'The test suite is green.', '4 passing tests.']) {
      expect(check(t), t).toHaveLength(1)
      expect(check(t, true), t).toHaveLength(1)
      expect(check(t, true, true), t).toEqual([])
    }
  })

  it('does not object to careful or negative wording', () => {
    for (const t of ['The tests do not pass yet.', 'The tests should pass now.', 'I could not run the tests.', 'Run the tests to see if they pass.', 'Once the tests pass, commit.', 'I did not check that tests pass.']) expect(check(t), t).toEqual([])
  })

  it('notices files and functions that do not exist', () => {
    expect(check('I fixed `src/cart.js` and removed `old.js`. `total()` uses `package.json`.')).toEqual([])
    expect(check('I updated `src/basket.js`.')).toEqual([expect.stringContaining('src/basket.js')])
    expect(check('I added `applyDiscount(items)`.')).toEqual([expect.stringContaining('applyDiscount')])
    expect(check('You could create `src/basket.js`. It uses `Node.js`.\n```js\nimport "./nothing.js"\n```')).toEqual([])
  })

  it('notices imports of packages the project does not have', () => {
    const patch = "+import a from 'listed'\n+import b from '@scope/pkg/x'\n+import fs from 'fs'\n+import { t } from 'node:test'\n+import c from './local.js'\n+const i = require('installed')\n+import left from 'left-pad-plus'\n-import gone from 'gone'\n import old from 'context'"
    expect(unknownPackages(folder, 'src/cart.js', patch)).toEqual(['left-pad-plus'])
    expect(unknownPackages(folder, 'src/cart.py', '+import numpy')).toEqual([])
  })
})
