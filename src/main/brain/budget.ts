import type { BrainSettings, Spend, Usage } from '../../shared/types'
import type { Db } from '../db'
import { ModelError } from '../providers/common'

export interface Price { in: number | null; out: number | null }
export interface Reservation { maxTokens: number; /** Replaces the reservation with what was really used. `received` is the size of the reply so far, for calls that ended without a count. */ settle(usage: Usage | null, received: number, billed: boolean): void }
interface Held { task: string; usd: number; tokens: number }

const tokens = (bytes: number) => Math.ceil(bytes / 2.5) // Rather too many than too few.
/** Below this, a reply is too short to be useful. */
const SMALLEST_REPLY = 1024

/**
 * Spending limits for cloud models. The most a call can cost is set aside before it starts, and its length is capped to fit.
 * So calls that run at the same time cannot pass a limit together. Models without a known price count against a token limit.
 */
export class Budget {
  private held = new Set<Held>()
  constructor(private db: Db, private limits: () => BrainSettings, private now: () => number = Date.now) {}

  spend(task: string): Spend {
    const midnight = new Date(this.now()).setHours(0, 0, 0, 0)
    const sum = (where: string, value: string | number) => this.db.get(`SELECT coalesce(sum(cost), 0) usd, coalesce(sum(CASE WHEN cost IS NULL THEN tokens END), 0) tokens FROM spending WHERE ${where}`, value) as { usd: number; tokens: number }
    const { taskUsd, dayUsd, taskTokens, dayTokens } = this.limits()
    return { task: { ...sum('task_id = ?', task) }, day: { ...sum('at >= ?', midnight) }, limits: { taskUsd, dayUsd, taskTokens, dayTokens } }
  }

  reserve(task: string, price: Price, requestBytes: number, wanted: number): Reservation {
    const spent = this.spend(task), { limits } = spent
    const known = price.in !== null && price.out !== null, kind = known ? 'usd' : 'tokens'
    const heldBy = (own: boolean) => [...this.held].reduce((sum, h) => sum + (!own || h.task === task ? h[kind] : 0), 0)
    const taskLeft = (known ? limits.taskUsd : limits.taskTokens) - spent.task[kind] - heldBy(true)
    const dayLeft = (known ? limits.dayUsd : limits.dayTokens) - spent.day[kind] - heldBy(false)
    const input = tokens(requestBytes)
    const inputCost = known ? (input * 1.25 * price.in!) / 1e6 : input
    const perToken = known ? price.out! / 1e6 : 1
    const free = known && !price.in && !price.out
    const room = perToken ? Math.floor((Math.min(taskLeft, dayLeft) - inputCost) / perToken) : Math.min(taskLeft, dayLeft) >= inputCost ? wanted : 0
    if (!free && room < Math.min(wanted, SMALLEST_REPLY)) {
      const [name, limit] = dayLeft <= taskLeft ? ['today', known ? limits.dayUsd : limits.dayTokens] : ['this task', known ? limits.taskUsd : limits.taskTokens]
      throw new ModelError('limit', `The spending limit for ${name} (${known ? `$${limit.toFixed(limit > 0 && limit < 0.01 ? 4 : 2)}` : `${limit.toLocaleString('en-US')} tokens for models without a known price`}) leaves no room for this cloud call, so it was not sent. You can change the limit in Settings.`)
    }
    const maxTokens = free ? wanted : Math.min(wanted, room)
    const held: Held = { task, usd: known ? inputCost + maxTokens * perToken : 0, tokens: known ? 0 : input + maxTokens }
    this.held.add(held)
    return {
      maxTokens,
      settle: (usage, received, billed) => {
        if (!this.held.delete(held) || !billed || !this.db.raw.isOpen) return
        const counted = usage && usage.input !== null && usage.output !== null
        const out = counted ? usage.output! : tokens(received), all = (counted ? usage.input! + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) : input) + out
        const cost = usage?.cost ?? (known ? inputCost + out * perToken : null)
        this.db.run('INSERT INTO spending (at, task_id, cost, tokens) VALUES (?, ?, ?, ?)', this.now(), task, cost, all)
      }
    }
  }
}
