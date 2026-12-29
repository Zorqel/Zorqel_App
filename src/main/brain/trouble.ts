import { existsSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'
import type { BrainSettings, TroubleRule } from '../../shared/types'
import type { ProjectReader } from './reader'
import { failureCount, isCheck, isTestRun, passCount, ranNothing, sameRun } from './runs'

export interface Trouble { rule: TroubleRule; /** What was measured, in words for the user. */ found: string; /** The error text or claim it is about. */ evidence: string; /** The command that keeps failing. */ command?: string }

/** What one run of a test or build said. failures is Infinity when it failed without saying how often. */
export interface Score { failures: number; passes: number }
export const better = (a: Score, b: Score): boolean => a.failures < b.failures || (a.failures === b.failures && a.passes > b.passes)
export function scoreOf(ok: boolean, output: string): Score { const f = failureCount(output); return { failures: ok && !f ? 0 : f || Infinity, passes: passCount(output) ?? 0 } }

/** Removes what differs between two runs of the same failure, such as times. Counts stay, because fewer failures is progress. */
const signature = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\d+(\.\d+)?\s*(ms|s|sec|seconds|minutes)\b|duration_ms\s+[\d.]+|0x[0-9a-f]+|\d{1,2}:\d{2}(:\d{2})?(\.\d+)?|\d{4}-\d{2}-\d{2}/gi, '#').replace(/\s+/g, ' ').trim().slice(-3000)

/** Slower than this, the clock says more about the server than about the model. */
const TOKENS_PER_MINUTE = 200

/**
 * Simple, testable signs that a model is stuck. Each is a measurement, not a judgement about the model's thinking.
 * Better test results reset everything. A new state of the files resets the clock. Going back to an old state is no progress.
 */
export class TroubleDetector {
  private calls = new Map<string, number>()
  private errors = new Map<string, Map<string, number>>()
  /** By failing command: the states of the files it failed with. */
  private attempts = new Map<string, { states: Set<string>; count: number }>()
  private best = new Map<string, Score>()
  private states = new Set<string>()
  private thinking: { chars: number; since: number; /** The newest part, to notice when it goes in circles. */ tail: string } | null = null
  /** The model's own time and letters since the last progress. */
  private worked = 0; private wrote = 0; private beatAt: number | null = null
  /** True when a test run passed and nothing changed since. */
  testsPassed = false
  testsRan = false
  /** Something was tried: a change, or a command that failed. */
  attempted = false
  /** How often the model said that it is finished while a required test was missing. */
  unfinished = 0

  constructor(private limits: () => BrainSettings, private now: () => number = Date.now) {}

  /** The files as they are before the work. */
  begin(state: string): void { this.states.add(state) }

  /** A new conversation begins. What tests said about the files stays true. */
  fresh(): void { this.calls.clear(); this.errors.clear(); this.attempts.clear(); this.thinking = null; this.unfinished = 0; this.clock() }
  private clock(): void { this.worked = this.wrote = 0 }

  /** Before a tool runs. */
  call(tool: string, input: Record<string, unknown>): Trouble | null {
    this.thinking = null
    const key = `${tool} ${stable(input)}`, count = (this.calls.get(key) ?? 0) + 1
    this.calls.set(key, count)
    if (count < this.limits().sameCalls) return null
    this.calls.delete(key)
    return { rule: 'loop', found: `The same ${tool} call with the same input came ${count} times.`, evidence: stable(input).slice(0, 2000) }
  }

  /** Files changed, whoever changed them. Returns true when they were never like this before. */
  changed(state: string): boolean {
    this.testsPassed = false
    for (const key of this.calls.keys()) if (!/^(edit|write) /.test(key)) this.calls.delete(key)
    if (this.states.has(state)) return false
    this.states.add(state)
    this.clock()
    return true
  }

  result(tool: string, input: Record<string, unknown>, ok: boolean, output: string, state: string): Trouble | null {
    const command = tool === 'shell' ? sameRun(String(input.command)) : null, target = `${tool} ${command ?? input.path ?? ''}`
    if (command !== null && (isCheck(command) || isTestRun(command, output))) {
      const score = scoreOf(ok, output), old = this.best.get(command)
      ok = score.failures === 0
      if (isTestRun(command, output)) { this.testsRan = true; this.testsPassed = ok && !ranNothing(output) }
      if (!old || better(score, old)) this.best.set(command, score)
      if (old && better(score, old)) this.fresh()
    }
    if (ok) { this.errors.delete(target); this.attempts.delete(target); return null }
    this.attempted = true
    let tries = 0
    if (command !== null) {
      const a = this.attempts.get(target)
      if (!a) this.attempts.set(target, { states: new Set([state]), count: 0 })
      else if (!a.states.has(state)) { a.states.add(state); tries = ++a.count }
    }
    const about = { evidence: output.trim().slice(-6000), ...(command !== null ? { command } : {}) }
    if (tries >= this.limits().fixAttempts) { this.attempts.delete(target); this.errors.delete(target); return { rule: 'fix_attempts', found: `"${command!.slice(0, 200)}" still fails after ${tries} different fix attempts.`, ...about } }
    const seen = this.errors.get(target) ?? new Map<string, number>()
    this.errors.set(target, seen)
    const key = signature(output), count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    if (!key || count < this.limits().sameErrors) return null
    seen.delete(key)
    return { rule: 'same_error', found: `The same error came back ${count} times.`, ...about }
  }

  /** The model wrote something. Pauses between pieces only count up to ten seconds, so waiting for a server is not work. */
  beat(chars: number): void {
    const at = this.now()
    if (this.beatAt !== null) this.worked += Math.min(10_000, at - this.beatAt)
    this.beatAt = at
    this.wrote += chars
  }
  /** Reading, commands, a new connection and the user are not the model's time. */
  rest(): void { this.beatAt = null }
  stalled(): Trouble | null {
    const { idleMinutes } = this.limits()
    if (this.worked < idleMinutes * 60_000 || this.wrote / 4 < idleMinutes * TOKENS_PER_MINUTE) return null
    this.clock()
    return { rule: 'no_progress', found: `The model worked for ${idleMinutes} ${idleMinutes === 1 ? 'minute' : 'minutes'} without a useful file change or a better test result.`, evidence: '' }
  }

  reasoning(chars: number, text = ''): void {
    const t = (this.thinking ??= { chars: 0, since: this.now(), tail: '' })
    t.chars += chars
    t.tail = (t.tail + text).slice(-24_000)
  }
  /** Tokens of the thinking that is going on now. */
  get thought(): number { return this.thinking ? Math.round(this.thinking.chars / 4) : 0 }
  /** Grows with every word or tool call, so a caller can see that thinking has ended. */
  acts = 0
  /** Text or a tool call ends a stretch of thinking. */
  acted(): void { this.thinking = null; this.acts++ }

  /** Asked regularly, because a silent model sends nothing that could trigger a check. */
  overthinking(/** Tokens that still fit into the context. */ room = Infinity): Trouble | null {
    if (!this.thinking) return null
    const { thinkingTokens, thinkingMinutes } = this.limits(), circles = repeats(this.thinking.tail), tokens = Math.round(this.thinking.chars / 4), minutes = (this.now() - this.thinking.since) / 60_000
    if (!circles && tokens < Math.min(thinkingTokens, room) && minutes < thinkingMinutes) return null
    this.thinking = null
    return { rule: 'endless_thinking', found: circles ? `The model's thinking repeats itself, after about ${tokens.toLocaleString('en-US')} tokens without an answer or action.` : `The model was thinking for ${minutes < 1 ? 'under a minute' : `${Math.round(minutes)} min`} and about ${tokens.toLocaleString('en-US')} tokens without an answer or action.`, evidence: '' }
  }
}

/** True when the newest 200 letters came at least four times before. Hard work also takes long, but it does not repeat itself word for word. */
export function repeats(text: string): boolean {
  const plain = text.replace(/\s+/g, ' '), last = plain.slice(-200)
  if (last.length < 200) return false
  let count = 0
  for (let at = plain.indexOf(last); at >= 0 && at < plain.length - 200; at = plain.indexOf(last, at + 200)) count++
  return count >= 4
}

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x))

const HEDGE = /\b(not|never|no longer|should|would|could|may|might|can|if|once|until|unless|when|will|expect(ed)?|cannot|unable|before|previously|originally|e\.g\.|example|suggest|recommend|consider)\b|n't\b|\?/i
const DONE = /\b(add(ed|s)|creat(ed|es)|fix(ed|es)|chang(ed|es)|updat(ed|es)|defin(ed|es)|implement(ed|s)|renam(ed|es)|remov(ed|es)|mov(ed|es)|edit(ed|s)|exists?|calls?|uses?|contains?|located|is in|are in)\b/i
const CLAIMS_PASS = /\b(tests?|suite)\b[^.\n]{0,60}\b(pass(es|ed|ing)?|succeed(s|ed)?|green)\b|\b(pass(es|ed|ing)?)\b[^.\n]{0,20}\btests?\b/i

/** Compares a final answer with what can be checked. It covers test results, file names and function names. It is not a general truth test. */
export function unsupportedClaims(text: string, d: { testsPassed: boolean; testsRan: boolean }, reader: ProjectReader, files: string[], deleted: string[]): string[] {
  const out = new Set<string>()
  const prose = text.replace(/```[\s\S]*?(```|$)/g, '')
  for (const sentence of prose.split(/(?<=[.!?:])\s+|\n+/)) {
    if (HEDGE.test(sentence)) continue
    if (CLAIMS_PASS.test(sentence) && !d.testsPassed) out.add(d.testsRan ? 'It says tests pass, but no test run passed after the last change.' : 'It says tests pass, but no tests ran in this task.')
    if (!DONE.test(sentence)) continue
    for (const [, name] of sentence.matchAll(/`([^`\n]+)`/g)) {
      if (/^[\w.@()[\]-]+(\/[\w.@()[\]-]+)*\.[a-z][a-z0-9]{0,5}$/i.test(name!) && !/^(https?:|node:|\d)/.test(name!)) {
        const want = name!.toLowerCase(), known = (list: string[]) => list.some((f) => f.toLowerCase() === want || f.toLowerCase().endsWith(`/${want}`))
        if (/^(node|vue|next|react|express|three|d3|chart|socket)\.(js|io)$/i.test(name!) || known(files) || known(deleted)) continue
        if (/[\\/]/.test(name!) || /\.(jsx?|tsx?|mjs|cjs|py|rs|go|java|cs|cpp|c|h|rb|php|json|ya?ml|toml|md|html|css|sql|sh|ps1)$/i.test(name!)) out.add(`It mentions the file "${name}", which does not exist in the project.`)
      }
      const call = /^(?:[\w$]+\.)*([A-Za-z_$][\w$]{2,})\([^)]*\)$/.exec(name!)
      if (call && reader.search(call[1]!) === 'No matches found.') out.add(`It mentions the function "${call[1]}", which is not in the project's code.`)
    }
  }
  return [...out]
}

/** Packages that new JavaScript or TypeScript lines import, but that the project neither lists nor has installed. */
export function unknownPackages(folder: string, file: string, patch: string): string[] {
  if (!/\.[cm]?[jt]sx?$/i.test(file)) return []
  const roots: string[] = []
  for (let dir = path.dirname(path.join(folder, file)); ; dir = path.dirname(dir)) { roots.push(dir); if (path.relative(folder, dir) === '' || dir === path.dirname(dir)) break }
  const manifests = roots.flatMap((dir) => { try { return [JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))] } catch { return [] } })
  if (!manifests.length) return []
  const listed = new Set(manifests.flatMap((m) => [m.name, ...['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((k) => Object.keys(m[k] ?? {}))]))
  let aliases = ''
  for (const dir of roots) for (const f of ['tsconfig.json', 'jsconfig.json']) try { aliases += readFileSync(path.join(dir, f), 'utf8') } catch { /* none */ }
  const found = new Set<string>()
  for (const line of patch.split('\n')) {
    if (!line.startsWith('+')) continue
    for (const [, spec] of line.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)["']([^"'./~#][^"']*)["']/g)) {
      const name = spec!.startsWith('@') ? spec!.split('/').slice(0, 2).join('/') : spec!.split('/')[0]!
      if (/^[a-z]+:/.test(spec!) || name.startsWith('@/') || builtinModules.includes(name) || listed.has(name) || aliases.includes(`"${name}`) || roots.some((dir) => existsSync(path.join(dir, 'node_modules', name)))) continue
      found.add(name)
    }
  }
  return [...found]
}
