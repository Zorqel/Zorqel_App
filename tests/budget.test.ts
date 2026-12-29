import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Budget } from '../src/main/brain/budget'
import { Db } from '../src/main/db'
import { BRAIN_DEFAULTS } from '../src/shared/brain'

let dir: string, db: Db, now: number, limits = BRAIN_DEFAULTS, budget: Budget
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'zorqel-budget-')); db = new Db(path.join(dir, 'a.db')); now = new Date(2026, 11, 27, 12).getTime(); limits = { ...BRAIN_DEFAULTS, taskUsd: 0.1, dayUsd: 0.25, taskTokens: 10_000, dayTokens: 15_000 }; budget = new Budget(db, () => limits, () => now) })
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
const price = { in: 4, out: 20 }, none = { in: null, out: null }
const used = (input: number, output: number) => ({ input, output, cost: (input * price.in + output * price.out) / 1e6 })

describe('spending limits', () => {
  it('shortens a call to what is left, and refuses when too little is left', () => {
    const a = budget.reserve('t', price, 2500, 16_000)
    expect(a.maxTokens).toBeLessThan(5000)
    expect(() => budget.reserve('t', price, 2500, 16_000), 'all is set aside').toThrow('spending limit for this task ($0.10)')
    a.settle(used(1000, 100), 0, true)
    expect(budget.spend('t').task.usd).toBeCloseTo(0.006)
    expect(budget.reserve('t', price, 2500, 16_000).maxTokens).toBeGreaterThan(1024)
  })

  it('holds for calls that run at the same time, whatever they really use', () => {
    // Every model uses all it is allowed to. Random order and sizes.
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const open: { r: ReturnType<Budget['reserve']>; bytes: number }[] = []
    let refused = 0
    for (let i = 0; i < 3000; i++) {
      if (random() < 0.6) { const bytes = Math.floor(random() * 20_000); try { open.push({ r: budget.reserve(`t${Math.floor(random() * 4)}`, price, bytes, 200 + Math.floor(random() * 16_000)), bytes }) } catch { refused++ } }
      else if (open.length) { const { r, bytes } = open.splice(Math.floor(random() * open.length), 1)[0]!; const input = Math.floor(bytes / 2.5); r.settle(random() < 0.2 ? null : used(input, r.maxTokens), random() < 0.5 ? 0 : r.maxTokens, true) }
      for (const t of ['t0', 't1', 't2', 't3']) expect(budget.spend(t).task.usd).toBeLessThanOrEqual(limits.taskUsd + 1e-9)
      expect(budget.spend('t0').day.usd).toBeLessThanOrEqual(limits.dayUsd + 1e-9)
    }
    expect(refused).toBeGreaterThan(100)
  })

  it('counts tokens when the price is not known', () => {
    const a = budget.reserve('t', none, 2500, 16_000)
    expect(a.maxTokens).toBe(9000)
    a.settle({ input: 1000, output: 9000, cost: null }, 0, true)
    expect(() => budget.reserve('t', none, 10, 2000)).toThrow('10,000 tokens')
    expect(budget.reserve('t', price, 10, 2000).maxTokens, 'the dollar limit is separate').toBe(2000)
  })

  it('counts the whole day over all tasks, also deleted ones, and starts again at midnight', () => {
    for (const t of ['a', 'b']) budget.reserve(t, price, 0, 4000).settle(used(0, 4900), 0, true)
    budget.reserve('c', price, 0, 2000).settle(used(0, 2000), 0, true)
    expect(() => budget.reserve('d', price, 0, 4000)).toThrow('spending limit for today')
    now += 13 * 3600_000
    expect(budget.reserve('d', price, 0, 4000).maxTokens).toBe(4000)
  })

  it('counts a broken call by what arrived, and a refused one not at all', () => {
    budget.reserve('t', price, 2500, 2000).settle(null, 2500, true)
    expect(budget.spend('t').task.usd).toBeCloseTo((1000 * 1.25 * 4 + 1000 * 20) / 1e6)
    budget.reserve('u', price, 2500, 2000).settle(null, 0, false)
    expect(budget.spend('u').task.usd).toBe(0)
  })
})
