import { useEffect, useState } from 'react'
import type { Tryout } from '../../shared/types'
import { call } from './api'
import { Dialog } from './ui'

/** Pictures of a visual test. A click shows one large. */
export function Pictures({ ids, notes }: { ids: number[]; notes?: Record<number, string> }) {
  const [data, setData] = useState<Record<number, string>>({})
  const [open, setOpen] = useState<number | null>(null)
  const key = ids.join()
  useEffect(() => {
    let old = false
    for (const id of key ? key.split(',').map(Number) : []) void call('brain.picture', id).then((d) => { if (!old) setData((all) => ({ ...all, [id]: d })) }, () => {})
    return () => { old = true }
  }, [key])
  return (
    <>
      <ul className="shots">{ids.map((id, i) => data[id] && <li key={id}><button type="button" title={notes?.[id] || 'Show large'} onClick={() => setOpen(id)}><img src={data[id]} alt={`Picture ${i + 1} of the test`} /></button></li>)}</ul>
      {open !== null && data[open] && <Dialog title="Picture from the test" wide onClose={() => setOpen(null)}><img className="large" src={data[open]} alt="Picture from the test" />{notes?.[open] && <p className="hint">{notes[open]}</p>}</Dialog>}
    </>
  )
}

const RESULT = { open: 'being tested', met: 'met', not_met: 'not met', not_checked: 'not checked' }

/** What came out when Zorqel tried the result. */
export function TryoutPanel({ tryout: t }: { tryout: Tryout }) {
  const met = t.checks.filter((c) => c.result === 'met').length
  return (
    <section aria-label="Tried out" className="tryout">
      <h2>Tried out</h2>
      <p className={t.state === 'done' && met === t.checks.length && !t.found.length ? 'good' : 'hint'}>{t.state === 'running' ? 'Zorqel is trying it out now. You see and hear nothing of it.' : t.state === 'closed' ? 'This test did not finish.' : `${met} of ${t.checks.length} met.`}{t.state === 'done' && (t.looked ? ` ${t.looked} looked at the pictures.` : ' Nobody looked at the pictures.')}</p>
      <ul className="checks">{t.checks.map((c, i) => <li key={i} className={c.result}><strong>{RESULT[c.result]}</strong> {c.text}{c.proof && <p className="hint">{c.proof}</p>}</li>)}</ul>
      {t.found.length > 0 && <><h3>Measured by Zorqel</h3><ul className="findings">{t.found.map((f) => <li key={f} className="blocking">{f}</li>)}</ul></>}
      {t.pictures.length > 0 && <Pictures ids={t.pictures.map((p) => p.id).slice(-8)} notes={Object.fromEntries(t.pictures.map((p) => [p.id, p.note]))} />}
      {t.state === 'done' && <p className="hint">Start it yourself in the project folder: <code>{t.command}</code></p>}
    </section>
  )
}
