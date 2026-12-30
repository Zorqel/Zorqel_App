import { useEffect, useState } from 'react'
import type { UpdateState } from '../../shared/types'
import { call, formatSize } from './api'
import { Dialog, ErrorText, useAction } from './ui'

function useUpdate(): [UpdateState | null, (s: UpdateState) => void] {
  const [state, setState] = useState<UpdateState | null>(null)
  useEffect(() => { void call('update.get').then(setState, () => {}); return window.zorqel.onEvent((e) => { if (e.type === 'update') setState(e.state) }) }, [])
  return [state, setState]
}

/** Shown in the sidebar for as long as there is a newer version. */
export function UpdateNotice() {
  const [state] = useUpdate()
  const [open, setOpen] = useState(false)
  const f = state?.found
  if (!state || !f) return null
  return (
    <>
      <button type="button" className="update" onClick={() => setOpen(true)}><strong>{state.ready ? 'Update is ready' : 'Update available'}</strong><span>{state.progress !== null ? `Downloading… ${Math.round(state.progress * 100)}%` : `Zorqel ${f.version}`}</span></button>
      {open && <UpdateDialog state={state} onClose={() => setOpen(false)} />}
    </>
  )
}

function UpdateDialog({ state, onClose }: { state: UpdateState; onClose: () => void }) {
  const { busy, error, run } = useAction()
  const f = state.found!, loading = state.progress !== null
  return (
    <Dialog title={`Zorqel ${f.version}`} wide onClose={onClose}>
      <p>You have {state.current}. The new version is {formatSize(f.size)} and comes from Zorqel's page on GitHub. Your chats, projects, settings and keys stay.</p>
      {f.notes && <pre className="input notes-text" tabIndex={0}>{f.notes}</pre>}
      {loading && <p role="status">Downloading… {Math.round(state.progress! * 100)}%</p>}
      {state.ready && <p className="good" role="status">Downloaded and checked. Zorqel closes, installs the update and opens again.</p>}
      <ErrorText text={error || state.error} />
      <footer>
        <button type="button" onClick={() => void run(() => call('app.openLink', f.page))}>See it on GitHub</button>
        <button type="button" onClick={onClose}>{loading ? 'Hide' : 'Later'}</button>
        {state.ready ? <button type="button" className="primary" disabled={busy} onClick={() => void run(() => call('update.install'))}>Close and install</button>
          : <button type="button" className="primary" disabled={busy || loading} onClick={() => void run(() => call('update.download'))}>Download</button>}
      </footer>
    </Dialog>
  )
}

/** In the settings: look now, and whether Zorqel looks by itself. */
export function UpdateSettings() {
  const [state, setState] = useUpdate()
  const [said, setSaid] = useState('')
  const { busy, error, run } = useAction()
  if (!state) return null
  return (
    <>
      <h3>Updates</h3>
      <div className="row"><button type="button" disabled={busy} onClick={() => void run(async () => { setSaid(''); const s = await call('update.check'); setState(s); setSaid(s.found ? `Zorqel ${s.found.version} is available. See the button in the sidebar.` : 'You have the newest version.') })}>{busy ? 'Looking…' : 'Look for updates'}</button>{said && <span className="hint" role="status">{said}</span>}</div>
      <label className="check"><input type="checkbox" checked={state.auto} onChange={(e) => { const auto = e.target.checked; void run(async () => setState(await call('update.auto', auto))) }} /> Look for updates once a day</label>
      <p className="hint">Zorqel asks GitHub for the newest version. GitHub sees your internet address, as every web site does, and nothing else is sent. Nothing is downloaded or installed without your click.</p>
      <ErrorText text={error} />
    </>
  )
}
