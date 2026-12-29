import { describe, expect, it } from 'vitest'
import { failureCount, isCheck, isTest, isTestRun, passCount, ranNothing, readRun, sameRun } from '../src/main/brain/runs'

/** What Windows PowerShell 5.1 made of a run of the owner's task, shortened. */
const NOISE = 'python : test_a (t.T.test_a) ... ok\nAt line:1 char:1\n+ python -m unittest discover -s tests -v 2>&1\n+ ~~~~~\n    + CategoryInfo          : NotSpecified: (test_a:String) [], RemoteException\n    + FullyQualifiedErrorId : NativeCommandError\n \n'
const OK = '----------------------------------------------------------------------\nRan 16 tests in 20.308s\n\nOK\n', BAD = 'Ran 16 tests in 21.316s\n\nFAILED (failures=3, errors=2)\n'
const UNIT = 'python -m unittest discover -s tests -v 2>&1'

describe('what a run says', () => {
  it('believes a complete summary, and not the false exit code of PowerShell', () => {
    expect(readRun(UNIT, false, NOISE + OK)).toEqual({ ok: true, shellNoise: true })
    expect(readRun('pytest -q 2>&1', false, `${NOISE}====== 12 passed in 0.31s ======\n`)).toEqual({ ok: true, shellNoise: true })
  })

  it('believes the exit code in every other case', () => {
    for (const [why, output] of [
      ['failures', NOISE + BAD], ['no summary', NOISE], ['a summary without OK', `${NOISE}Ran 16 tests in 2s\n`], ['no sign of PowerShell', OK], ['too little covered', `${NOISE}12 passed in 0.3s\nFAIL Required test coverage of 90% not reached\n`],
      ['an unexpected success', `${NOISE}Ran 3 tests in 1s\n\nFAILED (unexpected successes=1)\n`], ['npm', `${NOISE}5 passed\nnpm ERR! code ELIFECYCLE\n`], ['no tests', `${NOISE}Ran 0 tests in 0s\n\nOK\n`]
    ] as const) expect(readRun(UNIT, false, output).ok, why).toBe(false)
  })

  it('reads an exit code that the model prints, and says when nobody can tell', () => {
    const shown = 'python -m unittest 2>$null; Write-Host "TESTS EXIT CODE: $LASTEXITCODE"'
    expect(readRun(shown, true, 'TESTS EXIT CODE: 0\n').ok).toBe(true)
    expect(readRun(shown, true, 'TESTS EXIT CODE: 1\n').ok, 'the command itself ends without an error').toBe(false)
    expect(readRun(shown, true, '').ok).toBeNull()
    expect(readRun('npm test | Out-String; echo "EXIT=$LASTEXITCODE"', true, 'something\nEXIT=0\n').ok).toBeNull()
    expect(readRun('npm test || true', true, 'something').ok).toBeNull()
    expect(readRun('npm test || true', true, '2 failed, 1 passed').ok).toBe(false)
    expect(readRun('npm test | tail -5', true, '5 passed').ok).toBe(true)
  })
})

it('counts failed tests of unittest as failed, and not as passed', () => {
  const one = 'Ran 1 test in 0.1s\n\nFAILED (failures=1)\n', many = 'Ran 16 tests in 2s\n\nFAILED (failures=3, errors=2)\n'
  expect([passCount(one), failureCount(one), ranNothing(one)]).toEqual([0, 1, false])
  expect([passCount(many), failureCount(many)]).toEqual([11, 5])
  expect([passCount(OK), failureCount(OK)]).toEqual([16, null])
  expect(passCount('Ran 2 tests in 1s\n\nFAILED (failures=141, errors=1)\n'), 'parts of a test count as failures too').toBe(0)
})

describe('commands', () => {
  it('knows the same test in other words', () => {
    const name = 'python -m unittest discover -s tests'
    for (const c of [UNIT, name, `${UNIT} | Out-String`, `${name} -v; Write-Host "TESTS EXIT CODE: $LASTEXITCODE"`, `${name} 2>$null; Write-Host "EXIT: $LASTEXITCODE"`, `${UNIT} | Out-String; Write-Host "EXIT: $LASTEXITCODE"`, `${name}  -v 2>&1 | Select-Object -Last 40`, `${name} 2>&1 | tail -n 20`]) expect(sameRun(c), c).toBe(name)
    expect(sameRun('pytest tests/test_a.py -v')).not.toBe(sameRun('pytest -v'))
    expect(sameRun('npm test && npm run build')).toBe('npm test && npm run build')
    expect(sameRun('node show.js -v'), 'only tests and builds are shortened').toBe('node show.js -v')
  })

  it('does not take a look at files for a test run', () => {
    for (const c of ['ls tests', 'Get-ChildItem -Force tests', 'cat tests/test_a.py | head -20', 'git commit -m "fix tests"', 'cd tests', 'mkdir tests; echo done', 'rg "test" src', 'python -c "import unittest, inspect; print(inspect.getsource(unittest.TestProgram.runTests))"', 'type build.log', 'pip install pytest', 'echo "npm test"']) expect([isTest(c), isCheck(c)], c).toEqual([false, false])
    for (const c of ['npm test', 'cd app && npm test', 'cd C:\\a\\b; python -m pytest -q 2>&1', 'node --test', 'python tests/run.py', '.\\gradlew test', 'python -m unittest tests.test_a -v', '$env:X=1; pytest', 'python -W ignore -m unittest discover tests']) expect(isTest(c), c).toBe(true)
    expect(isCheck('npm run build 2>&1 | Out-String')).toBe(true)
  })
})

describe('scripts that a model writes itself', () => {
  // The owner's snake game: 30 checks passed several times, and Zorqel said that no test has run.
  const own = "$env:SDL_VIDEODRIVER='dummy'; $env:SDL_AUDIODRIVER='dummy'; .venv\\Scripts\\python test_snake.py"
  const lines = 'pygame 2.6.1\nHello from the pygame community.\nPASS  1a snake moves\nPASS  1b snake grows\nPASS  1c wall kills\n\nALL TESTS PASSED\n'

  it('are tests by their name, also with an underscore', () => {
    for (const c of [own, 'python test_snake.py', 'node tests/run_tests.js', 'node snake-test.mjs', 'python tests.py']) expect(isTest(c), c).toBe(true)
    for (const c of ['node latest.js', 'python contest.py', 'node attestation.js', 'python snake.py', 'python -m pip install pytest', 'Get-Content test_output.txt']) expect(isTest(c), c).toBe(false)
  })

  it('are tests by what they print, but looking at old results is none', () => {
    expect(isTestRun('node check_assets.js', 'PASS: files exist\nPASS: hero has a picture\n')).toBe(true)
    expect(isTestRun('Get-Content test_output.txt', lines)).toBe(false)
    expect(isTestRun('python snake.py', 'Score: 5\nOK\n')).toBe(false)
    expect(isTestRun('git log', 'PASS the salt\n')).toBe(false)
  })

  it('count, and settings before the test do not hide the result', () => {
    expect([passCount(lines), failureCount(lines), readRun(own, true, lines).ok]).toEqual([3, null, true])
    expect(readRun(own, true, '').ok, 'the exit code is the one of the test').toBe(true)
    expect(readRun('cd app; python test_a.py', true, '').ok).toBe(true)
    expect(readRun('python test_a.py; python test_b.py', true, '').ok, 'the first one could have failed').toBeNull()
    const bad = lines.replace('PASS  1c', 'FAIL  1c').replace('ALL TESTS PASSED', '')
    expect([failureCount(bad), readRun(own, true, bad).ok, readRun(own, false, bad).ok]).toEqual([1, false, false])
  })
})
