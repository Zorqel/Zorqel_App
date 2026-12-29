/** Reads what a test or build command really said. The exit code alone is not enough on Windows, and neither is the text of the command. */

// Not only whole words: test_snake.py, run_tests.js and snake-test.mjs are tests too, but "latest" and "contest" are not.
const TEST = /(?<![a-z])tests?(?![a-z])|\b(jest|vitest|mocha|pytest|unittest|rspec|phpunit|ctest|playwright|tox)\b/i
const CHECK = /\b(build|tsc|typecheck|type-check|lint|eslint|cargo (check|clippy)|go vet|make|mvn|gradlew?|msbuild|compile|javac)\b/i
/** These only look at files, move them or print. A file named test does not make them a test run. */
const QUIET = /^(cd|chdir|pushd|popd|set-location|sl|ls|dir|gci|get-childitem|cat|type|gc|get-content|head|tail|less|more|wc|echo|write-host|write-output|printf|rg|grep|egrep|select-string|sls|findstr|find|where|which|get-command|get-item|test-path|resolve-path|stat|file|mkdir|md|new-item|ni|touch|rm|rmdir|rd|del|remove-item|ri|cp|copy|copy-item|mv|move|move-item|ren|rename-item|set-content|add-content|out-file|out-string|select-object|sort-object|measure-object|git|code|notepad|set|export|sleep|start-sleep|pip3?|python3?\s+-m\s+pip|(npm|pnpm|yarn|bun)\s+(i|install|ci|add|remove|uninstall|update|ls|list|view))(\.exe)?(\s|$)/i

/** The parts of a command that run a program, without code that is given as text. */
function working(command: string): string {
  const bare = command.replace(/(\s-(?:c|e|p|pe|-eval|-print|Command)\s+)("(?:[^"\\`]|[\\`].)*"|'[^']*')/g, '$1x')
  // Separators inside quotes belong to an argument.
  const parts = bare.match(/(?:"[^"]*"|'[^']*'|[^;|&\n"']|(?<=[<>])&|&(?=\d))+/g) ?? []
  return parts.map((p) => p.trim().replace(/^[({\s]+/, '')).filter((p) => p && !QUIET.test(p)).join(' ; ')
}
/** Lines such as "PASS  snake moves". Scripts that a model writes itself often report like this. */
const PASSED = /^\s*(?:\[)?(?:PASS(?:ED)?|OK)\]?(?:\s*[:-]\s*|\s+)(?!\d+\s*$)\S.*$/gm, FAILED = /^\s*(?:\[)?FAIL(?:ED)?\]?(?:\s*[:-]\s*|\s+)(?!\d+\s*$|\()\S.*$/gm
const isResult = (output: string): boolean => (output.match(PASSED)?.length ?? 0) + (output.match(FAILED)?.length ?? 0) >= 2 || /\bRan \d+ tests? in\b|^\W*all (\d+ )?tests? passed\b/im.test(output)
export const isTest = (command: string): boolean => TEST.test(working(command))
/** A test run by its name or by what it printed. Only showing a file with old results is none. */
export const isTestRun = (command: string, output: string): boolean => isTest(command) || (working(command) !== '' && isResult(output))
export const isCheck = (command: string): boolean => { const w = working(command); return TEST.test(w) || CHECK.test(w) }

/** Python's unittest: "Ran 5 tests" counts all of them, also those that failed. */
const unittest = (output: string): { ran: number; bad: number } | null => {
  const ran = [...output.matchAll(/\bRan (\d+) tests?\b/g)].at(-1), last = [...output.matchAll(/^\s*FAILED \(([^)]*)\)/gm)].at(-1)?.[1] ?? ''
  return ran ? { ran: Number(ran[1]), bad: [...last.matchAll(/\b(?:failures|errors)=(\d+)/g)].reduce((n, m) => n + Number(m[1]), 0) } : null
}

/** The number of failures a test or build reports, or null when it does not say. */
export function failureCount(output: string): number | null {
  const python = unittest(output)
  if (python?.bad) return python.bad
  const found = [/^\W*(?:fail(?:ed|ures|ing)?|errors?)\s*[:=]?\s+(\d+)\s*$/gim, /\b(\d+)\s+(?:tests?\s+|specs?\s+)?(?:failed|failing|failures?|errors?)\b/gi, /\b(?:failures|errors)=(\d+)/gi].flatMap((p) => [...output.matchAll(p)].map((m) => Number(m[1])))
  // Counted from single lines only when no summary says it.
  return found.length ? Math.max(...found) : output.match(FAILED)?.length ?? null
}

/** The number of passing tests a run reports, or null when it does not say. */
export function passCount(output: string): number | null {
  const python = unittest(output)
  if (python?.bad) return Math.max(0, python.ran - python.bad)
  const found = [/^\W*pass(?:ed|ing)?\s*[:=]?\s+(\d+)\s*$/gim, /\b(\d+)\s+(?:tests?\s+|specs?\s+)?(?:passed|passing)\b/gi, /\bRan (\d+) tests?\b/gi].flatMap((p) => [...output.matchAll(p)].map((m) => Number(m[1])))
  return found.length ? Math.max(...found) : output.match(PASSED)?.length ?? null
}
/** A test command that found no tests also ends without an error. That proves nothing. */
export const ranNothing = (output: string): boolean => (passCount(output) === 0 && !failureCount(output)) || /\bno tests? (files? )?(found|ran|were (run|found)|to run|collected)\b|\bcollected 0 items\b/i.test(output)

/** A shell can hide a failing exit code behind these. Then the output itself must show that tests passed. */
const MASKED = /\|\||[|;]|&\s*$/
/** Settings before the test, such as $env:MODE='x'; or cd app;, do not hide anything. The test is still the last thing that runs. */
const BEFORE = /^\s*(?:(?:\$[\w:]+\s*=\s*(?:"[^"]*"|'[^']*'|[^;'"|&]*)|(?:cd|chdir|set-location|sl|pushd)\s+(?:"[^"]*"|'[^']*'|[^;'"|&]*)|set\s+\w+=[^;|&]*)\s*(?:;|&&|\n)\s*)+/i
const alone = (command: string): string => command.replace(BEFORE, '')
/** The model prints the real exit code itself, after the run. */
const PRINTS = /;\s*(?:write-host|write-output|echo)\s+(["']?)([^"';|]*?)\$(?:\{?LASTEXITCODE\}?|\?)\1\s*$/i
/** Only changes how the output is shown or where it goes. */
const SHOWN = [/;\s*exit\s+\$LASTEXITCODE\s*$/i, /\|\s*(out-string|out-host|cat)(\s+-\w+(\s+\d+)?)*\s*$/i, /\|\s*(select-object|select)\s+-(last|first)\s+\d+\s*$/i, /\|\s*(tail|head)(\s+-n)?\s*-?\d*\s*$/i, /\s*[12*]?>\s*(&1|\$null|\/dev\/null|nul)\s*$/i]

/** The same test in other words gets the same name: without redirections, pipes that only shorten, printed exit codes and options for more text. */
export function sameRun(command: string): string {
  const all = command.trim().replace(/\s+/g, ' ')
  if (!isCheck(all)) return all
  let c = all.replace(PRINTS, '').trim()
  for (let before = ''; before !== c;) { before = c; for (const p of SHOWN) c = c.replace(p, '').trim() }
  return c.replace(/\s(-v{1,3}|-q{1,2}|--verbose|--quiet)(?=\s|$)/g, '').trim() || all
}

export interface Reading {
  /** null: the command hid its result, so nobody can tell. */
  ok: boolean | null
  /** The program did its work, and only PowerShell reports an error. */
  shellNoise: boolean
}

/**
 * Windows PowerShell 5.1 turns every line on the error stream into an error when a command has 2>&1, and then ends with exit code 1.
 * Python's unittest and others write normal progress there. So a complete summary without any failure wins over this one kind of exit code.
 */
export function readRun(command: string, exitOk: boolean, output: string): Reading {
  if (!isCheck(command) && !isTestRun(command, output)) return { ok: exitOk, shellNoise: false }
  const failures = failureCount(output), passes = passCount(output), print = PRINTS.exec(command)
  if (print) {
    const label = print[2]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), codes = [...output.matchAll(new RegExp(`${label}(-?\\d+|True|False)\\s*$`, 'gm'))], code = codes.at(-1)?.[1]
    // The printed number is the program's own exit code, unless a pipe before it ended last.
    if (code !== undefined && code !== '0' && code !== 'True') return { ok: false, shellNoise: false }
    if (code !== undefined && !failures && !MASKED.test(alone(command.replace(PRINTS, '')))) return { ok: true, shellNoise: false }
  }
  if (exitOk) return { ok: failures ? false : MASKED.test(alone(command)) && !passes && !ranNothing(output) ? null : true, shellNoise: false }
  const noise = /NativeCommandError/.test(output) && !!passes && !failures && !/^\s*(FAILED|ERROR)\b|\bFAIL(ED|URES?)?\b|npm ERR!|ELIFECYCLE|\bfatal\b/m.test(output) && (!/\bRan \d+ tests?\b/.test(output) || /^\s*OK\b/m.test(output))
  return { ok: noise, shellNoise: noise }
}
