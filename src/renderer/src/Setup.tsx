import { useEffect, useState } from 'react'
import type { SetupState, ToolId } from '../../shared/types'
import { call, formatSize } from './api'
import { copy } from './markdown'
import { Confirm, Dialog, ErrorText, useAction } from './ui'

const STATE = { ready: 'Ready', action: 'Needs action', optional: 'Optional', unsupported: 'Not supported' }

/** Shown once, before the sandbox runs for the first time. */
export function Notice({ onDone }: { onDone: (state: SetupState | null) => void }) {
  const { busy, error, run } = useAction()
  return (
    <Dialog title="Before Zorqel tests its first work" onClose={() => onDone(null)}>
      <p>Zorqel runs commands and tries out finished programs in a sandbox: a closed room on your PC. What runs there reaches only the project folder, and the internet only when you allow it. That protects you well, but not perfectly.</p>
      <p>The sandbox is made by Microsoft. <strong>It tells Microsoft when it was started and ended, the kind of error, the exit code and how long it ran.</strong> It does not send commands, file names or output. This cannot be turned off. Zorqel itself collects nothing.</p>
      <p className="hint">Without the sandbox, chats work as always. In Brain a model can then write files, but nothing runs and nothing is tested.</p>
      <ErrorText text={error} />
      <footer><button type="button" onClick={() => onDone(null)}>Not now</button><button type="button" className="primary" data-focus disabled={busy} onClick={() => void run(async () => onDone(await call('setup.accept')))}>{busy ? 'Testing…' : 'I understand, use the sandbox'}</button></footer>
    </Dialog>
  )
}

/** Each part with its state, and one button where something can be done. */
export function SetupList({ state, onState }: { state: SetupState; onState: (s: SetupState) => void }) {
  const { busy, error, run } = useAction()
  const [copied, setCopied] = useState(false)
  const go = (work: () => Promise<SetupState>) => void run(async () => onState(await work()))
  return (
    <>
      {state.changed && !state.ready && <p className="warn">Windows or Zorqel was updated since the sandbox last worked.</p>}
      <ul className="setup-list">{state.items.map((i) => (
        <li key={i.id} className={i.state}><strong>{i.name}</strong><span className={`tag ${i.state === 'ready' ? 'allowed' : i.state === 'action' ? 'not_allowed' : ''}`}>{STATE[i.state]}</span>
          <p>{i.text}</p>
          {i.fix && <div className="row"><button type="button" className="primary" disabled={busy} onClick={() => (i.fix!.id === 'update' ? void run(() => call('setup.update')) : go(() => call('setup.repair')))}>{i.fix.label}</button><span className="hint">{i.fix.about}</span></div>}</li>
      ))}</ul>
      <ErrorText text={error} />
      <div className="row"><button type="button" disabled={busy} onClick={() => go(() => call('setup.check'))}>{busy ? 'Checking…' : 'Check again'}</button><button type="button" disabled={busy} title="Removes leftovers of earlier tests and repeats the test. Your projects are not touched." onClick={() => go(() => call('setup.repair'))}>Repair</button>
        <button type="button" disabled={busy} title="Without keys, your name or private folders" onClick={() => void run(async () => { setCopied(await copy(await call('setup.report'))); setTimeout(() => setCopied(false), 2000) })}>{copied ? 'Copied' : 'Copy report'}</button></div>
    </>
  )
}

export function SetupDialog({ state, onState, onClose }: { state: SetupState; onState: (s: SetupState) => void; onClose: () => void }) {
  return (
    <Dialog title="Sandbox setup" wide onClose={onClose}>
      <p>{state.ready ? 'Everything is ready.' : 'Something is missing, so Zorqel cannot run or test its work yet. Chats work, and in Brain a model can write files.'}</p>
      <SetupList state={state} onState={onState} />
      <footer><button type="button" className={state.ready ? 'primary' : ''} data-focus onClick={onClose}>{state.ready ? 'Done' : 'Later'}</button></footer>
    </Dialog>
  )
}

/** Only what the user closed counts as seen. The page may be built anew before that. */
let closed = false
/** Watches over the setup while Brain is open. It says nothing when everything is ready. */
export function SetupGuard({ off }: { off: boolean }) {
  const [state, setState] = useState<SetupState | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => { void call('setup.get').then((s) => { setState(s); if (!closed && (s.notice || off)) setOpen(true) }, () => {}) }, [off])
  const done = (s: SetupState | null) => { if (s) setState(s); closed = !s || s.ready; setOpen(!closed) }
  return (
    <>
      {off && state && <p className="warn">{state.notice ? 'Zorqel does not run or test anything yet, because you have not read the notice about the sandbox.' : 'Zorqel cannot run or test anything now, because something is missing.'} The model can still write files. <button type="button" onClick={() => setOpen(true)}>{state.notice ? 'Read the notice' : 'What is missing?'}</button></p>}
      {open && state && (state.notice ? <Notice onDone={done} /> : <SetupDialog state={state} onState={setState} onClose={() => { closed = true; setOpen(false) }} />)}
    </>
  )
}

/** Settings: the state of the sandbox, and the tools Zorqel brought. */
export function SetupTab() {
  const [state, setState] = useState<SetupState | null>(null)
  const [notice, setNotice] = useState(false)
  const [removing, setRemoving] = useState<ToolId | null>(null)
  const [part, setPart] = useState<Partial<Record<ToolId, number>>>({})
  const { busy, error, run } = useAction()
  useEffect(() => { void call('setup.get').then(setState, () => {}); return window.zorqel.onEvent((e) => { if (e.type === 'tool') setPart((p) => ({ ...p, [e.id]: e.done / e.total })) }) }, [])
  if (!state) return null
  return (
    <div className="form">
      <h3>Sandbox</h3>
      <p className="hint">Zorqel tests its work in here, and nothing of it runs directly in your Windows. It is always used, so there is nothing to turn on.</p>
      {state.notice ? <p className="warn">Read the short notice first. <button type="button" onClick={() => setNotice(true)}>Read the notice</button></p> : <SetupList state={state} onState={setState} />}
      <h3>Tools for your projects</h3>
      <p className="hint">Zorqel uses what is installed on this PC. When something is missing, it can get the official version. That goes into Zorqel's own folder: no administrator rights, no restart, and no change to Windows or to your other programs. Every file is checked before it is used.</p>
      <ul className="setup-list">{state.tools.map((t) => (
        <li key={t.id}><strong>{t.name}</strong><span className={`tag ${t.where === 'none' ? '' : 'allowed'}`}>{t.where === 'pc' ? 'On this PC' : t.where === 'zorqel' ? `From Zorqel, ${t.version}` : 'Not found'}</span>
          <p>{t.about}{t.where === 'none' && ` Version ${t.version} from ${t.by} (${t.from}), ${formatSize(t.size)}.`}</p>
          {t.where === 'none' && <button type="button" disabled={busy || t.busy} onClick={() => void run(async () => { setPart((p) => ({ ...p, [t.id]: 0 })); try { setState(await call('setup.addTool', t.id)) } finally { setPart(({ [t.id]: _x, ...rest }) => rest) } })}>{part[t.id] !== undefined ? `Getting it… ${Math.round(part[t.id]! * 100)}%` : `Get ${t.name}`}</button>}
          {t.where === 'zorqel' && <button type="button" className="danger" disabled={busy} onClick={() => setRemoving(t.id)}>Remove</button>}</li>
      ))}</ul>
      <ErrorText text={error} />
      {notice && <Notice onDone={(s) => { setNotice(false); if (s) setState(s) }} />}
      {removing && <Confirm title="Remove this tool" action="Remove" text={`Delete ${state.tools.find((t) => t.id === removing)!.name} from Zorqel's folder? Projects that use it stop working until you get it again${removing === 'python' ? ', also their .venv folders' : ''}. Your files stay.`} onClose={() => setRemoving(null)} onYes={() => void run(async () => setState(await call('setup.removeTool', removing)))} />}
    </div>
  )
}
