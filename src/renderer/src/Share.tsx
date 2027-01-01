import { useEffect, useState } from 'react'
import type { ShareNetwork, ShareState } from '../../shared/types'
import { call } from './api'
import { copy } from './markdown'
import { Dialog, ErrorText, useAction } from './ui'

export function useShare(): ShareState | null {
  const [state, setState] = useState<ShareState | null>(null)
  useEffect(() => { void call('share.get').then(setState, () => {}); return window.zorqel.onEvent((e) => { if (e.type === 'share') setState(e.state) }) }, [])
  return state
}

const nameOf = (n: ShareNetwork) => `${n.id} (${n.address})${n.encrypted ? ', encrypted' : ''}`

/** Settings, Models: the user's other devices can use the model on this device. */
export function SharePart({ model }: { model: string }) {
  const state = useShare()
  const [chosen, setChosen] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const { busy, error, run } = useAction()
  // The networks of a device change without a message, so they are read again now and then.
  const [networks, setNetworks] = useState<ShareNetwork[]>([])
  useEffect(() => {
    const read = () => void call('share.get').then((s) => setNetworks(s.networks), () => {})
    read()
    const timer = setInterval(read, 5000)
    return () => clearInterval(timer)
  }, [])
  if (!state) return null
  const network = networks.find((n) => n.id === (chosen ?? state.network)) ?? networks[0]
  return (
    <section className="card" aria-label="Sharing">
      <header><div><h2>Share this model</h2><p className="hint">Your other devices can use it, for example Zorqel on a laptop. They reach only the model, never your chats, files, tools or settings.</p></div>
        <span className={`tag ${state.status === 'on' ? 'allowed' : state.status === 'failed' ? 'not_allowed' : ''}`}>{{ off: 'Off', on: 'On', waiting: 'Waiting', failed: 'Not working' }[state.status]}</span></header>
      {state.on ? <On state={state} model={model} /> : networks.length === 0 ? <p>This device is in no network where it could be shared.</p> : <>
        <label>Network
          <select value={network?.id} onChange={(e) => setChosen(e.target.value)}>{networks.map((n) => <option key={n.id} value={n.id}>{nameOf(n)}</option>)}</select></label>
        <Port state={state} />
        <div className="row"><button type="button" className="primary" disabled={busy || !network} onClick={() => setAsking(true)}>Turn on sharing</button><NewKey /></div>
      </>}
      <ErrorText text={error} />
      {asking && network && (
        <Dialog title="Share this model?" onClose={() => setAsking(false)}>
          <p>Devices in <strong>{network.id}</strong> can then use the model, but only with the key that Zorqel shows you.</p>
          {network.encrypted ? <p>Tailscale encrypts the connection.</p> : <p className="warn">This connection is not encrypted. Somebody in the same network could read the messages and the key. Use it only in a network that you trust. Between different networks, or to have it encrypted, Tailscale is the better way.</p>}
          <p>Windows may ask whether Zorqel may use the network. Allow it only for the kind of network you use. Without that, other devices cannot reach this device. Zorqel changes nothing in the firewall itself.</p>
          <p>While sharing is on, closing the window does not end Zorqel. It stays next to the clock, and "Quit" there ends it.</p>
          <footer><button type="button" data-focus onClick={() => setAsking(false)}>Cancel</button><button type="button" className="primary" onClick={() => { setAsking(false); void run(() => call('share.on', { network: network.id })) }}>Turn on</button></footer>
        </Dialog>
      )}
    </section>
  )
}

/** Programs such as routers and firewalls may expect a certain port. */
function Port({ state }: { state: ShareState }) {
  const [port, setPort] = useState(String(state.port))
  const { busy, error, run } = useAction()
  useEffect(() => setPort(String(state.port)), [state.port])
  const changed = port !== String(state.port)
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => call('share.port', Number(port))) }}>
      <label>Port<span className="row"><input type="number" required min={1024} max={65535} step={1} value={port} onChange={(e) => setPort(e.target.value)} /><button disabled={busy || !changed}>Save the port</button></span></label>
      {changed && state.on && <p className="hint">The address changes with it. Enter the new one on your other devices.</p>}
      <ErrorText text={error} />
    </form>
  )
}

/** A random key, or the user's own. */
function NewKey({ onDone }: { onDone?: () => void }) {
  const [open, setOpen] = useState(false)
  const [own, setOwn] = useState(false)
  const [key, setKey] = useState('')
  const { busy, error, run, setError } = useAction()
  const close = () => { setOpen(false); setOwn(false); setKey(''); setError(null) }
  return (
    <>
      <button type="button" disabled={busy} onClick={() => setOpen(true)}>New key</button>
      {open && (
        <Dialog title="Make a new key" onClose={close}>
          <form onSubmit={(e) => { e.preventDefault(); void run(() => call('share.newKey', own ? { own: key } : {})).then((ok) => { if (ok) { close(); onDone?.() } }) }}>
            <p>The old key stops working at once, also for a running answer. Enter the new one on each of your devices.</p>
            <label className="check"><input type="radio" name="key" data-focus checked={!own} onChange={() => setOwn(false)} /> A random key (the safest)</label>
            <label className="check"><input type="radio" name="key" checked={own} onChange={() => setOwn(true)} /> My own key</label>
            {own && <label>Your key<input type="text" required autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} /><span className="hint">At least 16 characters, without spaces. Do not use a password that you have somewhere else, because the home network is not encrypted.</span></label>}
            <ErrorText text={error} />
            <footer><button type="button" onClick={close}>Cancel</button><button className="danger" disabled={busy}>Use this key</button></footer>
          </form>
        </Dialog>
      )}
    </>
  )
}

function CopyButton({ what, get }: { what: string; get: () => Promise<string> }) {
  const [done, setDone] = useState(false)
  return <button type="button" aria-label={`Copy the ${what}`} onClick={() => void get().then(copy).then((ok) => { setDone(ok); setTimeout(() => setDone(false), 1500) }, () => {})}>{done ? 'Copied' : 'Copy'}</button>
}

function On({ state, model }: { state: ShareState; model: string }) {
  const [key, setKey] = useState<string | null>(null)
  const { busy, error, run } = useAction()
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 10_000); return () => clearInterval(t) }, [])
  const open = state.networks.find((n) => n.id === state.network)
  return (
    <>
      {state.text && <p className={state.status === 'failed' ? 'error' : 'warn'} role="status">{state.text}</p>}
      {state.status === 'failed' && <div className="row"><button type="button" disabled={busy} onClick={() => void run(() => call('share.otherPort'))}>Use another port</button><button type="button" disabled={busy} onClick={() => void run(() => call('share.on', { network: state.network! }))}>Try again</button></div>}
      {state.address && <>
        <dl className="facts share">
          <div><dt>Address</dt><dd className="row"><span className="mono">{state.address}</span><CopyButton what="address" get={async () => state.address!} /></dd></div>
          <div><dt>Key</dt><dd className="row"><span className="mono">{key ?? '••••••••••••'}</span><button type="button" onClick={() => { if (key) setKey(null); else void run(async () => setKey(await call('share.key'))) }}>{key ? 'Hide' : 'Show'}</button><CopyButton what="key" get={() => call('share.key')} /></dd></div>
        </dl>
        <p className="hint">On the other device, open Zorqel, then Settings, Connections, Add connection. Choose your own server, and enter this address and key. Other programs that work with OpenAI-compatible servers can use {model} too.</p>
        {open && !open.encrypted && <p className="hint">Not encrypted: only for a network that you trust.</p>}
      </>}
      <Port state={state} />
      <div><p className="label">Devices</p>
        {state.devices.length === 0 ? <p className="hint">No device has used it since Zorqel was started.</p> : <ul className="parts" aria-label="Devices">{state.devices.map((d) => <li key={d.address}><strong className="mono">{d.address}</strong><span>{d.active ? 'Working now' : ago(now - d.last)}</span></li>)}</ul>}</div>
      <label className="check"><input type="checkbox" checked={state.keepAwake} onChange={(e) => { const keepAwake = e.target.checked; void run(() => call('share.choose', { keepAwake })) }} /> Keep this device awake while sharing</label>
      {state.startWithWindows !== null && <label className="check"><input type="checkbox" checked={state.startWithWindows} onChange={(e) => { const startWithWindows = e.target.checked; void run(() => call('share.choose', { startWithWindows })) }} /> Start Zorqel with Windows, next to the clock</label>}
      <ErrorText text={error} />
      <div className="row"><button type="button" disabled={busy} onClick={() => void run(() => call('share.off'))}>Turn off sharing</button><NewKey onDone={() => setKey(null)} /></div>
    </>
  )
}

const ago = (ms: number): string => { const m = Math.floor(Math.max(0, ms) / 60_000); return m < 1 ? 'Used just now' : m < 60 ? `Used ${m} min ago` : `Used ${Math.floor(m / 60)} h ago` }

/** In the sidebar, always while sharing is on. */
export function ShareNotice({ onOpen }: { onOpen: () => void }) {
  const state = useShare()
  if (!state?.on) return null
  const active = state.devices.filter((d) => d.active).length
  return <button type="button" className="update" onClick={onOpen}><strong>{state.status === 'on' ? 'Your model is shared' : 'Sharing does not work now'}</strong><span role="status">{state.status !== 'on' ? state.text : active ? `${active} ${active === 1 ? 'device is' : 'devices are'} using it` : 'No device is using it now'}</span></button>
}
