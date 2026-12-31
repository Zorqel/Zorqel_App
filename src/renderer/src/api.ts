import type { Channel, Payload, Reply, Results } from '../../shared/ipc'
import type { AppEvent } from '../../shared/types'

declare global {
  interface Window { zorqel: { invoke(channel: string, payload: unknown): Promise<Reply<unknown>>; onEvent(listener: (event: AppEvent) => void): () => void } }
}

export async function call<C extends Channel>(channel: C, ...payload: Payload<C> extends void ? [] : [Payload<C>]): Promise<Results[C]> {
  const reply = (await window.zorqel.invoke(channel, payload[0])) as Reply<Results[C]>
  if (!reply.ok) throw new Error(reply.error)
  return reply.value
}

export const formatSize = (n: number): string => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${Math.round(n / 1024)} KB` : n < 1_073_741_824 ? `${(n / 1_048_576).toFixed(1)} MB` : `${(n / 1_073_741_824).toFixed(1)} GB`)
export const formatCost = (n: number): string => (n === 0 ? '$0' : n < 0.0001 ? '<$0.0001' : `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`)
export const formatCount = (n: number): string => n.toLocaleString('en-US')
export const formatTime = (ms: number): string => {
  if (ms > 0 && ms < 9950) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')} s`
  const s = Math.round(ms / 1000), m = Math.floor(s / 60)
  return s < 60 ? `${s} s` : m < 60 ? `${m} min${s % 60 ? ` ${s % 60} s` : ''}` : `${Math.floor(m / 60)} h ${m % 60} min`
}
/** How full the context is. The limit is unknown for some servers. */
export const formatContext = (used: number | null, limit: number | null): string | null =>
  used === null && limit === null ? null : `Context ${formatCount(used ?? 0)} / ${limit === null ? 'unknown' : `${formatCount(limit)}${used ? ` (${Math.round((used / limit) * 100)}%)` : ''}`}`
