import { useEffect, useRef, useState, type ReactNode } from 'react'
import logo from './logo.png'

const PATHS: Record<string, string> = {
  sidebar: 'M2.5 3h11v10h-11zM6.2 3v10', plus: 'M8 2.5v11M2.5 8h11', search: 'M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9M10.4 10.4 14 14', gear: 'M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6M10 3v3M6 10v3',
  send: 'M8 13.5v-11M3.5 7 8 2.5 12.5 7', stop: 'M4 4h8v8H4z', clip: 'M12.5 7.5 7.8 12.2a3 3 0 0 1-4.2-4.2l5-5a2 2 0 0 1 2.8 2.8l-5 5a1 1 0 0 1-1.4-1.4l4.4-4.4',
  play: 'M4.5 3v10l8-5z', chart: 'M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5', close: 'M3.5 3.5l9 9M12.5 3.5l-9 9', pin: 'M5.5 2.5h5M6.5 2.5v4l-2 2.5h7l-2-2.5v-4M8 9v4.5', left: 'M10 3 5 8l5 5', right: 'M6 3l5 5-5 5', more: 'M3 8h.01M8 8h.01M13 8h.01', folder: 'M2 4.5h4l1.5 1.5H14v7H2z', trash: 'M3 4.5h10M6 4.5v-2h4v2M4.5 4.5l.5 9h6l.5-9', file: 'M4 2h5l3 3v9H4zM9 2v3h3', lock: 'M4 7h8v6.5H4zM5.5 7V5a2.5 2.5 0 0 1 5 0v2'
}
export const Icon = ({ name }: { name: string }) => <svg className="icon" viewBox="0 0 16 16" aria-hidden="true"><path d={PATHS[name]} /></svg>
/** The Z of the Zorqel logo. It is a registered logo and not under the MIT licence, see README.md. */
export const Mark = () => <img className="mark" src={logo} alt="" draggable={false} />

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
    // Opening the dialog moves focus to its Close button, so the intended control is focused afterwards.
    ref.current?.querySelector<HTMLElement>('[data-focus], form input, form select')?.focus()
  }, [])
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }}>
      <header><h2>{title}</h2><button type="button" className="ghost" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
      {children}
    </dialog>
  )
}

export function Confirm({ title, text, action, onYes, onClose }: { title: string; text: string; action: string; onYes: () => void; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{text}</p>
      <footer><button type="button" onClick={onClose} data-focus>Cancel</button><button type="button" className="danger" onClick={() => { onYes(); onClose() }}>{action}</button></footer>
    </Dialog>
  )
}

/** Runs an action, shows that it is busy, and keeps the error text. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await work(); return true } catch (e) { setError((e as Error).message); return false } finally { setBusy(false) }
  }
  return { busy, error, run, setError }
}
export const ErrorText = ({ text }: { text: string | null }) => (text ? <p className="error" role="alert">{text}</p> : null)
