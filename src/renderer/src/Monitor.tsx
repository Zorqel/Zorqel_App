import { useEffect, useState } from 'react'
import type { Monitor, StrataPhase } from '../../shared/types'
import { call, formatCount, formatSize } from './api'
import { formatSpeed } from './Tools'

const STATE: Record<StrataPhase, string> = { none: 'Not installed', paused: 'Not installed', installing: 'Installing', stopped: 'Stopped', asleep: 'Not loaded, loads with the next message', starting: 'Loading', ready: 'Loaded', stopping: 'Stopping', failed: 'Does not run' }
const NO = 'Not available'

/** Reads every 2 seconds while somebody can see it. undefined: not read yet. null: this server has no monitor. */
function useMonitor(read: () => Promise<Monitor | null>): { monitor: Monitor | null | undefined; error: string | null } {
  const [state, setState] = useState<{ monitor: Monitor | null | undefined; error: string | null }>({ monitor: undefined, error: null })
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>, over = false
    const look = async () => {
      if (!document.hidden) {
        // Old numbers go away with an error, so nobody takes them for new ones.
        const next = await read().then((monitor) => ({ monitor, error: null }), (e: Error) => ({ monitor: undefined, error: e.message }))
        if (over) return
        setState(next)
        if (next.monitor === null) return
      }
      if (!over) timer = setTimeout(() => void look(), 2000)
    }
    void look()
    return () => { over = true; clearTimeout(timer) }
  }, [read])
  return state
}

const part = (used: number | null, total: number | null, say: (n: number) => string): string => (used === null ? NO : total === null ? say(used) : `${say(used)} of ${say(total)} (${Math.round((used / total) * 100)}%)`)

function Facts({ m }: { m: Monitor }) {
  const { card, memory, last } = m, works = !!m.active
  // While nothing is running there is no speed now, so the last answer's is shown and named so.
  const speed = (now: number | null, before: number | null | undefined) => (works ? (now === null ? `${NO} at the moment` : formatSpeed(now)) : before ? `${formatSpeed(before)} in the last answer` : m.active === null ? NO : 'No answer yet')
  const tokens = (n: number) => formatCount(n)
  const facts: [string, string][] = [
    ['State', STATE[m.phase]],
    ['Requests', m.active === null ? NO : works ? `${m.active} running${m.waiting ? `, ${m.waiting} waiting` : ''}` : m.waiting ? `${m.waiting} waiting` : 'None'],
    ['Writing', speed(m.writing, last?.writing)], ['Reading', speed(m.reading, last?.reading)],
    ['Context', m.context === null ? NO : works ? (m.used === null ? `${NO} at the moment, ${tokens(m.context)} tokens at most` : `${part(m.used, m.context, tokens)} tokens, without the answer`) : last && last.used !== null ? `${part(last.used, m.context, tokens)} tokens in the last answer` : `${tokens(m.context)} tokens, not in use`],
    ['Graphics memory', part(card?.used ?? null, card?.total ?? null, formatSize)],
    ['Use of the graphics card', card?.load === null || !card ? NO : `${Math.round(card.load)}%`],
    ['Temperature', card?.temperature === null || !card ? NO : `${Math.round(card.temperature)} °C`],
    ['Memory of the device', part(memory?.used ?? null, memory?.total ?? null, formatSize)]
  ]
  return <>
    {m.phase === 'ready' ? <dl className="facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl> : <p>{STATE[m.phase]}. The numbers come from the engine, so they are only here while the model is loaded.</p>}
    {m.phase === 'ready' && <p className="hint">{card?.name && `${card.name}. `}The memory values are for all programs on that device. Looking at this does not load the model or keep it loaded.</p>}
  </>
}

const readOwn = () => call('strata.monitor')
/** Settings, Models: the model on this device. */
export function MonitorCard() {
  const { monitor, error } = useMonitor(readOwn)
  return <section className="card" aria-label="Monitor"><h2>Monitor</h2>{error ? <p className="error" role="alert">{error}</p> : monitor ? <Facts m={monitor} /> : <p className="hint">Reading…</p>}</section>
}

/** For a model that another Zorqel shares. Other servers have nothing to show here. */
export function RemoteMonitor({ modelRef }: { modelRef: string }) {
  const [read] = useState(() => () => call('models.monitor', modelRef)), { monitor, error } = useMonitor(read)
  if (!monitor && !error) return null
  return <section aria-label="Monitor" className="server"><h3>Monitor</h3>{error ? <p className="error" role="alert">{error}</p> : <Facts m={monitor!} />}</section>
}

/** While an answer does not begin: whether the model is still loading, on this device or on the one that shares it. */
export function useLoading(modelRef: string | null, waiting: boolean): boolean {
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    setLoading(false)
    if (!modelRef || !waiting) return
    let timer: ReturnType<typeof setTimeout>, over = false
    const look = async () => {
      const m = await call('models.monitor', modelRef).catch(() => undefined)
      if (over || m === null) return
      setLoading(m?.phase === 'starting')
      timer = setTimeout(() => void look(), 3000)
    }
    timer = setTimeout(() => void look(), 1500)
    return () => { over = true; clearTimeout(timer) }
  }, [modelRef, waiting])
  return loading
}
