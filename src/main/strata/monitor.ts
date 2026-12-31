import { z } from 'zod'
import type { Monitor } from '../../shared/types'

const number = z.number().finite().nonnegative().nullable()
/** What another Zorqel sends about its model. It is only shown, so everything else in the answer is left out. */
export const MONITOR = z.object({
  phase: z.enum(['none', 'paused', 'installing', 'stopped', 'asleep', 'starting', 'ready', 'stopping', 'failed']),
  reading: number, writing: number, context: number, used: number, active: number, waiting: number,
  last: z.object({ reading: number, writing: number, used: number }).nullable(),
  card: z.object({ name: z.string().max(200).nullable(), used: number, total: number, load: number, temperature: number }).nullable(),
  memory: z.object({ used: number, total: number }).nullable()
})

export const NOTHING: Omit<Monitor, 'phase'> = { reading: null, writing: null, context: null, used: null, active: null, waiting: null, last: null, card: null, memory: null }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
/** A speed of 0 means that nothing was measured. */
const speed = (v: unknown): number | null => num(v) || null
const list = (v: unknown): any[] => (Array.isArray(v) ? v : [])
const perSecond = (tokens: number | null, ms: number | null): number | null => (tokens && ms ? (tokens * 1000) / ms : null)

/** Reads Strata's /v1/telemetry. What it does not report is null, and never guessed. */
export function readTelemetry(raw: unknown): Omit<Monitor, 'phase' | 'waiting'> {
  const t = (raw && typeof raw === 'object' ? raw : {}) as any, card = list(t.devices)[0], done = list(t.recent)[0], active = num(t.work?.active)
  const prompt = num(done?.prompt_tokens), out = num(done?.output_tokens)
  return {
    reading: speed(t.rates?.prefill_tok_s), writing: speed(t.rates?.answer_tok_s), context: num(t.model?.context) || null,
    used: active ? num(list(t.work?.requests)[0]?.prompt_tokens) : null, active,
    last: done ? { reading: perSecond(prompt === null ? null : prompt - (num(done.reused) ?? 0), num(done.prompt_ms)), writing: perSecond(out, num(done.decode_ms)), used: prompt === null || out === null ? null : prompt + out } : null,
    card: card ? { name: typeof card.name === 'string' ? card.name.slice(0, 200) : null, used: num(card.mem_used), total: num(card.mem_total) || null, load: num(card.util), temperature: num(card.temp) } : null,
    memory: num(t.ram?.total) ? { used: num(t.ram.used), total: num(t.ram.total) } : null
  }
}
