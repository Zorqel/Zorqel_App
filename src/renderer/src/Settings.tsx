import { useEffect, useState } from 'react'
import { BRAIN_DEFAULTS } from '../../shared/brain'
import { isExposed, isLocalAddress } from '../../shared/network'
import { PROVIDERS } from '../../shared/providers'
import { BUILT_IN, type BrainSettings, type Connection, type HiddenReason, type McpPreset, type McpServer, type Model, type ProviderType, type Settings as SettingsType, type SettingsTab, type TestResult, type Tri } from '../../shared/types'
import { call, formatCount } from './api'
import { LocalModels } from './LocalModels'
import { UpdateSettings } from './Update'
import { SetupDialog } from './ModelSetup'
import { SetupTab } from './Setup'
import { Confirm, Dialog, ErrorText, useAction } from './ui'
import { VoiceSettings } from './Voice'

interface Props { connections: Connection[]; models: Model[]; servers: McpServer[]; settings: SettingsType; onSettings: (s: SettingsType) => void; reload: () => Promise<void>; onClose: () => void; tab?: SettingsTab }
const TABS: SettingsTab[] = ['Connections', 'Models', 'Tools', 'Brain', 'Sandbox', 'General']
const tabId = (t: SettingsTab) => `tab-${t.replace(' ', '-')}`

export function Settings(props: Props) {
  const [tab, setTab] = useState<SettingsTab>(props.tab ?? 'Connections')
  return (
    <main className="settings">
      <header className="top"><h1>Settings</h1><button type="button" onClick={props.onClose}>Back to chat</button></header>
      <div className="tabs" role="tablist" aria-label="Settings sections">
        {TABS.map((t, i) => (
          <button key={t} role="tab" id={tabId(t)} aria-selected={tab === t} aria-controls="settings-panel" tabIndex={tab === t ? 0 : -1} onClick={() => setTab(t)}
            onKeyDown={(e) => {
              const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
              if (!step) return
              const next = TABS[(i + step + TABS.length) % TABS.length]!
              setTab(next); document.getElementById(tabId(next))?.focus()
            }}>{t}</button>
        ))}
      </div>
      <div id="settings-panel" role="tabpanel" aria-labelledby={tabId(tab)} className="panel">
        {tab === 'Connections' ? <Connections {...props} /> : tab === 'Models' ? <LocalModels /> : tab === 'Tools' ? <Tools servers={props.servers} /> : tab === 'Brain' ? <BrainTab {...props} /> : tab === 'Sandbox' ? <SetupTab /> : <General {...props} />}
      </div>
    </main>
  )
}

// ---- connections ----

function Connections({ connections, models, reload }: Props) {
  const [editing, setEditing] = useState<Connection | 'new' | null>(null)
  return (
    <>
      <div className="intro"><p>Connect a model on your own hardware or a cloud provider. Keys are encrypted with your Windows account and never shown again.</p><button type="button" className="primary" onClick={() => setEditing('new')}>Add connection</button></div>
      {connections.length === 0 && <p className="empty">No connections yet. Zorqel can also run a model itself: see "Models".</p>}
      {connections.map((c) => <ConnectionCard key={c.id} connection={c} models={models.filter((m) => m.connectionId === c.id)} reload={reload} onEdit={() => setEditing(c)} />)}
      {editing && <ConnectionDialog connection={editing === 'new' ? null : editing} reload={reload} onClose={() => setEditing(null)} />}
    </>
  )
}

function ConnectionDialog({ connection, reload, onClose }: { connection: Connection | null; reload: () => Promise<void>; onClose: () => void }) {
  const [type, setType] = useState<ProviderType>(connection?.type ?? 'custom')
  const [name, setName] = useState(connection?.name ?? PROVIDERS.custom.label)
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? PROVIDERS.custom.baseUrl)
  const [key, setKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [own, setOwn] = useState(connection?.type === 'custom' ? (connection.own ? 'yes' : 'no') : '')
  const { busy, error, run } = useAction()
  const internet = type === 'custom' && /^https?:\/\/[^/]/i.test(baseUrl) && !isLocalAddress(baseUrl)
  const [vpn, setVpn] = useState(connection?.vpn ?? false)
  const [first, setFirst] = useState(connection?.firstSeconds?.toString() ?? ''), [idle, setIdle] = useState(connection?.idleSeconds?.toString() ?? '')
  const plain = isExposed({ baseUrl, vpn: false }), limit = (v: string) => (v.trim() ? Number(v) : null)
  return (
    <Dialog title={connection ? 'Edit connection' : 'Add connection'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          const saved = await call('connections.save', { id: connection?.id, name, type, baseUrl, ...(internet ? { own: own === 'yes' } : {}), vpn: plain && vpn, firstSeconds: limit(first), idleSeconds: limit(idle), apiKey: key ? key : clearKey ? '' : undefined })
          await call('connections.refreshModels', saved.id)
          await reload()
          onClose()
        })
      }}>
        <label>Provider
          <select value={type} onChange={(e) => {
            const next = e.target.value as ProviderType
            if (name === PROVIDERS[type].label) setName(PROVIDERS[next].label)
            setType(next); setBaseUrl(PROVIDERS[next].baseUrl)
          }}>{Object.entries(PROVIDERS).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}</select>
        </label>
        {PROVIDERS[type].note && <p className="hint">{PROVIDERS[type].note}</p>}
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} /></label>
        <label>Base URL<input value={baseUrl} onChange={(e) => { setBaseUrl(e.target.value); setVpn(false) }} required spellCheck={false} /></label>
        {internet && <label>Who runs this server?<select required value={own} onChange={(e) => setOwn(e.target.value)}><option value="">Please choose</option><option value="yes">I do, on my own hardware</option><option value="no">Someone else, as a cloud service</option></select>
          <span className="hint">This address is on the internet, so Zorqel cannot tell. For your own server, no spending limit applies and Zorqel does not ask before it sends code there.</span></label>}
        <label>API key{type === 'custom' ? ' (optional)' : ''}
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" placeholder={connection?.hasKey && !clearKey ? 'Saved. Leave empty to keep it.' : ''} required={type !== 'custom' && !connection?.hasKey} />
        </label>
        {connection?.hasKey && <label className="check"><input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} /> Remove the saved key</label>}
        {plain && !vpn && <p className="warn">This server is not on this device and uses http, so messages{key || connection?.hasKey ? ' and your key' : ''} are not encrypted on the network. Others there could read them. Use https or a VPN.</p>}
        {plain && <label className="check"><input type="checkbox" checked={vpn} onChange={(e) => setVpn(e.target.checked)} />I reach this server through a VPN, which encrypts the connection</label>}
        <details><summary>Waiting times</summary><div className="grid"><label>First answer, seconds<input type="number" min={5} max={7200} value={first} placeholder="600" onChange={(e) => setFirst(e.target.value)} /></label><label>Pause during an answer, seconds<input type="number" min={5} max={7200} value={idle} placeholder="180" onChange={(e) => setIdle(e.target.value)} /></label></div>
          <p className="hint">After this time Zorqel ends the request. A large model can need minutes to load, or to read a long conversation.</p></details>
        <ErrorText text={error} />
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? 'Connecting…' : 'Save'}</button></footer>
      </form>
    </Dialog>
  )
}

const HIDDEN: Record<HiddenReason | 'user', string> = { other_use: 'not for conversations', old: 'older or being switched off', duplicate: 'same model under another name', unused: 'another built-in model is in use', user: 'hidden by you' }
const WORD: Record<Tri, string> = { yes: 'yes', no: 'no', unknown: '?' }

function ConnectionCard({ connection, models, reload, onEdit }: { connection: Connection; models: Model[]; reload: () => Promise<void>; onEdit: () => void }) {
  const [result, setResult] = useState<TestResult | null>(null)
  const [filter, setFilter] = useState('')
  const [adding, setAdding] = useState('')
  const [open, setOpen] = useState<Model | null>(null)
  const [tuning, setTuning] = useState<Model | null>(null)
  const [removing, setRemoving] = useState(false)
  const { busy, error, run } = useAction()
  const [all, setAll] = useState(false)
  const hidden = models.filter((m) => m.hidden).length, builtIn = connection.id === BUILT_IN
  const shown = models.filter((m) => (all || !m.hidden) && `${m.name} ${m.modelId}`.toLowerCase().includes(filter.toLowerCase()))
  return (
    <section className="card" aria-label={connection.name}>
      <header>
        <div><h2>{connection.name}</h2>{builtIn ? <p className="hint">It runs on this device. Start, stop or delete it under "Models".</p> : <p className="hint mono">{connection.baseUrl}</p>}</div>
        {!builtIn && <div className="row">
          <button type="button" disabled={busy} onClick={() => void run(async () => setResult(await call('connections.test', connection.id)))}>Test</button>
          <button type="button" disabled={busy} onClick={() => void run(async () => { setResult(await call('connections.refreshModels', connection.id)); await reload() })}>Refresh models</button>
          <button type="button" onClick={onEdit}>Edit</button>
          <button type="button" className="danger" onClick={() => setRemoving(true)}>Remove</button>
        </div>}
      </header>
      {isExposed(connection) && <p className="warn">Not encrypted: this server is not on this device and uses http. If you reach it through a VPN, confirm that under Edit.</p>}
      {busy && <p className="hint" role="status">Contacting the server…</p>}
      {result && !busy && <p className={result.ok ? 'good' : 'error'} role="status">{result.message}</p>}
      <ErrorText text={error} />
      {hidden > 0 && <p className="row"><span>{models.length - hidden} of {models.length} models are shown.</span><button type="button" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${models.length}`}</button><span className="hint">Left out: speech, image and other special models, older versions and duplicates.</span></p>}
      {models.length > 8 && <input type="search" aria-label={`Filter models of ${connection.name}`} placeholder={`Filter ${models.length} models`} value={filter} onChange={(e) => setFilter(e.target.value)} />}
      {models.length > 0 && (
        <div className="table models" tabIndex={0}>
          <table>
            <thead><tr><th>Model</th><th>Context</th><th>Tools</th><th>Images</th><th>Reasoning</th><th>Price in / out</th><th><span className="sr">Details</span></th></tr></thead>
            <tbody>{shown.slice(0, 200).map((m) => (
              <tr key={m.id}>
                <td title={m.modelId}>{m.name}{m.alias && <span className="hint mono"> {m.modelId}</span>}{m.hidden && <span className="hint"> · {HIDDEN[m.hidden]}</span>}</td><td>{m.contextSize ? formatCount(m.contextSize) : '?'}</td><td>{WORD[m.tools]}</td><td>{WORD[m.images]}</td><td>{WORD[m.reasoning]}</td>
                <td>{m.priceIn === null || m.priceOut === null ? 'unknown' : `$${m.priceIn} / $${m.priceOut}`}</td>
                <td><span className="row nowrap"><button type="button" aria-label={`Set up ${m.name}`} onClick={() => setTuning(m)}>Set up</button><button type="button" aria-label={`Details for ${m.name}`} onClick={() => setOpen(m)}>Details</button></span></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {shown.length > 200 && <p className="hint">Showing the first 200. Use the filter to find others.</p>}
      {!builtIn && <form className="row" onSubmit={(e) => { e.preventDefault(); void run(async () => { await call('models.add', { connectionId: connection.id, modelId: adding }); setAdding(''); await reload() }) }}>
        <input aria-label={`Add a model to ${connection.name} by name`} placeholder="Add a model by name" value={adding} onChange={(e) => setAdding(e.target.value)} spellCheck={false} /><button disabled={!adding.trim()}>Add</button>
      </form>}
      {tuning && <SetupDialog model={tuning} connection={connection} reload={reload} onClose={() => setTuning(null)} />}
      {open && <ModelDialog model={open} reload={reload} onClose={() => setOpen(null)} />}
      {removing && <Confirm title="Remove connection" text={`Remove "${connection.name}", its saved key and its model list? Your chats are kept.`} action="Remove" onClose={() => setRemoving(false)} onYes={() => void run(async () => { await call('connections.remove', connection.id); await reload() })} />}
    </section>
  )
}

const TriSelect = ({ label, value, onChange }: { label: string; value: Tri; onChange: (v: Tri) => void }) => (
  <label>{label}<select value={value} onChange={(e) => onChange(e.target.value as Tri)}><option value="yes">Yes</option><option value="no">No</option><option value="unknown">Unknown</option></select></label>
)

function ModelDialog({ model: initial, reload, onClose }: { model: Model; reload: () => Promise<void>; onClose: () => void }) {
  const [model, setModel] = useState(initial)
  const [draft, setDraft] = useState(initial)
  const [show, setShow] = useState(initial.show)
  const [alias, setAlias] = useState(initial.alias ?? '')
  const [notes, setNotes] = useState<string[] | null>(null)
  const { busy, error, run } = useAction()
  const number = (v: string) => (v === '' ? null : Number(v))
  return (
    <Dialog title={model.name} onClose={onClose} wide>
      <p className="hint mono">{model.modelId}</p>
      <form onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          if (alias.trim() !== (model.alias ?? '')) await call('models.rename', { id: model.id, alias: alias.trim() || null })
          if (show !== model.show) await call('models.show', { id: model.id, show })
          if (JSON.stringify(draft) !== JSON.stringify(initial)) await call('models.update', { id: model.id, tools: draft.tools, images: draft.images, reasoning: draft.reasoning, contextSize: draft.contextSize, priceIn: draft.priceIn, priceOut: draft.priceOut })
          await reload(); onClose()
        })
      }}>
        <label>Name in Zorqel<input value={alias} maxLength={60} placeholder={model.alias ? 'Leave empty for the original name' : model.name} onChange={(e) => setAlias(e.target.value)} /></label>
        <div className="grid">
          <TriSelect label="Tools" value={draft.tools} onChange={(tools) => setDraft({ ...draft, tools })} />
          <TriSelect label="Images" value={draft.images} onChange={(images) => setDraft({ ...draft, images })} />
          <TriSelect label="Reasoning" value={draft.reasoning} onChange={(reasoning) => setDraft({ ...draft, reasoning })} />
          <label>Context size (tokens)<input type="number" min={1} step={1} value={draft.contextSize ?? ''} placeholder="Unknown" disabled={model.contextLive} title={model.contextLive ? 'Read from the running server' : undefined} onChange={(e) => setDraft({ ...draft, contextSize: number(e.target.value) })} />{model.contextLive && <span className="hint">Read from the server</span>}</label>
          <label>Input price ($ per million)<input type="number" min={0} step="any" value={draft.priceIn ?? ''} placeholder="Unknown" onChange={(e) => setDraft({ ...draft, priceIn: number(e.target.value) })} /></label>
          <label>Output price ($ per million)<input type="number" min={0} step="any" value={draft.priceOut ?? ''} placeholder="Unknown" onChange={(e) => setDraft({ ...draft, priceOut: number(e.target.value) })} /></label>
        </div>
        <label>In the model lists<select value={show === null ? 'auto' : show ? 'yes' : 'no'} onChange={(e) => setShow(e.target.value === 'auto' ? null : e.target.value === 'yes')}><option value="auto">Automatic{model.hidden && model.hidden !== 'user' ? `: left out, ${HIDDEN[model.hidden]}` : ''}</option><option value="yes">Always show</option><option value="no">Never show</option></select></label>
        <p className="hint">{{ provider: 'Prices come from the provider.', 'models.dev': 'Prices come from models.dev, an open list of models. They can differ from your bill.', 'built-in': 'Prices are from the official price page on 27 December 2026 and may have changed.', user: 'You entered these prices.', none: 'The price is unknown, so no cost is shown.' }[model.priceSource ?? 'none']}</p>
        <div className="row">
          <button type="button" disabled={busy} onClick={() => void run(async () => { const r = await call('models.check', model.id); setModel(r.model); setDraft((d) => ({ ...d, tools: r.model.tools, images: r.model.images, reasoning: r.model.reasoning })); setNotes(r.notes); await reload() })}>{busy ? 'Working…' : 'Check what it supports'}</button>
          <span className="hint">Sends up to three small requests, which a cloud provider may charge for.</span>
        </div>
        {notes && <ul className="notes" role="status">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        <ErrorText text={error} />
        <footer>
          {model.source === 'manual' && <button type="button" className="danger" onClick={() => void run(async () => { await call('models.remove', model.id); await reload(); onClose() })}>Remove model</button>}
          <button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button>
        </footer>
      </form>
    </Dialog>
  )
}

// ---- tools ----

function Tools({ servers }: { servers: McpServer[] }) {
  const [editing, setEditing] = useState<McpServer | 'new' | null>(null)
  const [removing, setRemoving] = useState<McpServer | null>(null)
  const own = servers.filter((s) => !s.preset)
  const { error, run } = useAction()
  return (
    <>
      <div className="intro"><p>Tool servers use the Model Context Protocol (MCP). They work in Chat and in Brain. Zorqel asks before a tool runs, unless you chose to always allow its server. A server on this device is a program with the same access as you have.</p></div>
      <ErrorText text={error} />
      <Presets servers={servers} />
      <div className="intro"><h2>Your own servers</h2><button type="button" onClick={() => setEditing('new')}>Add tool server</button></div>
      {own.length === 0 && <p className="empty">None yet. Use this for a server that is not in the list above.</p>}
      {own.map((s) => (
        <section className="card" key={s.id} aria-label={s.name}>
          <header>
            <div><h2>{s.name}</h2><p className="hint mono">{s.transport === 'stdio' ? [s.command, ...s.args].join(' ') : s.url}</p></div>
            <div className="row">
              <label className="check"><input type="checkbox" checked={s.enabled} onChange={(e) => void run(() => call('mcp.setEnabled', { id: s.id, enabled: e.target.checked }))} /> On</label>
              <button type="button" onClick={() => setEditing(s)}>Edit</button><button type="button" className="danger" onClick={() => setRemoving(s)}>Remove</button>
            </div>
          </header>
          <ServerState server={s} />
        </section>
      ))}
      {editing && <ServerDialog server={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {removing && <Confirm title="Remove tool server" text={`Remove "${removing.name}" and its saved values?`} action="Remove" onClose={() => setRemoving(null)} onYes={() => void run(() => call('mcp.remove', removing.id))} />}
    </>
  )
}

function ServerState({ server: s }: { server: McpServer }) {
  const { error, run } = useAction()
  return (
    <>
      <p role="status" className={s.state === 'error' ? 'error' : 'hint'}>{{ off: 'Off', connecting: s.preset ? 'Starting… The first time, this downloads the server.' : 'Connecting…', ready: `Ready · ${s.tools.length} ${s.tools.length === 1 ? 'tool' : 'tools'}`, error: s.error }[s.state]}</p>
      {s.tools.length > 0 && <details><summary>Tools</summary><ul className="notes">{s.tools.map((t) => <li key={t.name}><strong>{t.name}</strong> {t.description}</li>)}</ul></details>}
      {s.enabled && <label className="row nowrap">Its tools<select aria-label={`Permission for ${s.name}`} value={s.mode} onChange={(e) => { const mode = e.target.value as 'ask' | 'always'; void run(() => call('tools.permit', { group: s.id, mode, scope: 'new-chat' })) }}><option value="ask">Ask</option><option value="always">Always allow</option></select></label>}
      <ErrorText text={error} />
    </>
  )
}

function Presets({ servers }: { servers: McpServer[] }) {
  const [list, setList] = useState<McpPreset[]>([])
  const [asking, setAsking] = useState<McpPreset | null>(null)
  const { error, run } = useAction()
  useEffect(() => { void call('mcp.presets').then(setList) }, [])
  const groups = [...new Set(list.map((p) => p.group))], tools = servers.filter((s) => s.enabled).reduce((n, s) => n + s.tools.length, 0)
  const missing = new Set(list.filter((p) => p.missing).map((p) => p.needs))
  return (
    <section aria-label="Ready to use" className="presets">
      <h2>Ready to use</h2>
      <p className="hint">Free tool servers that many developers use. Almost all are made by others and are not part of Zorqel.</p>
      {tools > 30 && <p className="warn">{tools} tools are on. Their descriptions go along with every chat message, which can be too much for a small model. Turn on only what you need.</p>}
      {missing.has('node') && <p className="warn">Some servers need Node.js 24 or newer. <a href="https://nodejs.org/en/download" onClick={(e) => { e.preventDefault(); void call('app.openLink', 'https://nodejs.org/en/download') }}>Get Node.js</a>, then restart Zorqel.</p>}
      {missing.has('uv') && <p className="warn">Some servers need uv. <a href="https://docs.astral.sh/uv/getting-started/installation/" onClick={(e) => { e.preventDefault(); void call('app.openLink', 'https://docs.astral.sh/uv/getting-started/installation/') }}>Get uv</a>, then restart Zorqel.</p>}
      <ErrorText text={error} />
      {groups.map((g) => <div key={g}><h3>{g}</h3><ul className="preset-list">{list.filter((p) => p.group === g).map((p) => {
        const s = servers.find((x) => x.preset === p.id)
        return (
          <li key={p.id} className="card" aria-label={p.name}>
            <label className="check switch"><input type="checkbox" checked={!!s?.enabled} disabled={!p.ready && !s?.enabled} onChange={(e) => { if (e.target.checked) setAsking(p); else void run(() => call('mcp.usePreset', { presetId: p.id, enabled: false })) }} /><strong>{p.name}</strong></label>
            <p>{p.about}</p>
            {p.missing && <p className="hint">{p.missing}</p>}
            {s?.enabled && p.option?.kind === 'folder' && <p className="hint">Folder: <span className="mono">{s.option}</span></p>}
            {s?.enabled && <ServerState server={s} />}
          </li>
        )
      })}</ul></div>)}
      {asking && <PresetDialog preset={asking} server={servers.find((x) => x.preset === asking.id) ?? null} onClose={() => setAsking(null)} />}
    </section>
  )
}

function PresetDialog({ preset: p, server, onClose }: { preset: McpPreset; server: McpServer | null; onClose: () => void }) {
  const saved = p.option?.kind === 'token' && !!server?.secretNames.length
  const [option, setOption] = useState(p.option?.kind === 'folder' ? server?.option ?? '' : '')
  const { busy, error, run } = useAction()
  const link = (url: string, text: string) => <a href={url} onClick={(e) => { e.preventDefault(); void call('app.openLink', url) }}>{text}</a>
  return (
    <Dialog title={`Turn on ${p.name}?`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => {
        // The first start can take minutes, so the card shows how it goes.
        const started = call('mcp.usePreset', { presetId: p.id, enabled: true, ...(option.trim() ? { option: option.trim() } : {}) })
        started.catch(() => { /* Shown on the card. */ })
        await Promise.race([started, new Promise((r) => setTimeout(r, 800))])
        onClose()
      }) }}>
        <p>{p.about}</p>
        <p className="hint">Made by {p.by}. {link(p.source, 'About it')}</p>
        {p.needs === 'web' ? <p>This is an online service. When a model uses it, your question or search goes to <span className="mono">{p.runs}</span>.</p>
          : <p>This runs a program on your device, with your access rights. The first time, it is downloaded:<br /><span className="mono">{p.runs}</span></p>}
        {p.note && <p className="warn">{p.note}</p>}
        {p.option?.kind === 'folder' && <label>{p.option.label}<span className="row nowrap"><input value={option} required onChange={(e) => setOption(e.target.value)} placeholder="C:\Projects\my-app" /><button type="button" onClick={() => void run(async () => { const f = await call('brain.pickFolder'); if (f) setOption(f) })}>Browse</button></span></label>}
        {p.option?.kind === 'token' && <label>{p.option.label}<input type="password" autoComplete="off" value={option} required={!saved} placeholder={saved ? 'Saved. Leave empty to keep it.' : ''} onChange={(e) => setOption(e.target.value)} /><span className="hint">{p.option.help} {p.option.link && link(p.option.link, 'Make a token')}. It is encrypted like your API keys.</span></label>}
        <ErrorText text={error} />
        <footer><button type="button" data-focus={p.option ? undefined : true} onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Turn on</button></footer>
      </form>
    </Dialog>
  )
}

function ServerDialog({ server, onClose }: { server: McpServer | null; onClose: () => void }) {
  const [name, setName] = useState(server?.name ?? '')
  const [transport, setTransport] = useState<'stdio' | 'http'>(server?.transport ?? 'stdio')
  const [command, setCommand] = useState(server?.command ?? '')
  const [args, setArgs] = useState(server?.args.join('\n') ?? '')
  const [url, setUrl] = useState(server?.url ?? '')
  const [secrets, setSecrets] = useState('')
  const [replace, setReplace] = useState(!server?.secretNames.length)
  const { busy, error, run } = useAction()
  const split = transport === 'stdio' ? '=' : ':'
  return (
    <Dialog title={server ? 'Edit tool server' : 'Add tool server'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          let values: Record<string, string> | undefined
          if (replace) {
            values = {}
            for (const line of secrets.split('\n').map((l) => l.trim()).filter(Boolean)) {
              const at = line.indexOf(split)
              if (at < 1) throw new Error(`Each line must look like NAME${split}value.`)
              values[line.slice(0, at).trim()] = line.slice(at + 1).trim()
            }
          }
          const saved = await call('mcp.save', { id: server?.id, name, transport, command, args: args.split('\n').map((a) => a.trim()).filter(Boolean), url, secrets: values })
          void call('mcp.setEnabled', { id: saved.id, enabled: true })
          onClose()
        })
      }}>
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></label>
        <label>Type<select value={transport} onChange={(e) => setTransport(e.target.value as 'stdio' | 'http')}><option value="stdio">Program on this device</option><option value="http">Web address</option></select></label>
        {transport === 'stdio'
          ? <><label>Program<input value={command} onChange={(e) => setCommand(e.target.value)} required placeholder="npx" spellCheck={false} /></label><label>Arguments, one per line<textarea rows={3} value={args} onChange={(e) => setArgs(e.target.value)} spellCheck={false} /></label></>
          : <label>Address<input value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="https://" spellCheck={false} /></label>}
        {server && server.secretNames.length > 0 && <label className="check"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace saved values ({server.secretNames.join(', ')})</label>}
        {replace && <label>{transport === 'stdio' ? 'Environment variables' : 'Headers'} (optional), one per line as NAME{split}value<textarea rows={2} value={secrets} onChange={(e) => setSecrets(e.target.value)} spellCheck={false} autoComplete="off" /></label>}
        <p className="hint">These values are encrypted like API keys.</p>
        {transport === 'stdio' && <p className="warn">Saving starts this program now, and each time Zorqel opens while it is on.</p>}
        <ErrorText text={error} />
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save and start</button></footer>
      </form>
    </Dialog>
  )
}

// ---- general ----

function General({ settings, onSettings, models, connections }: Props) {
  const [info, setInfo] = useState<{ version: string; dataFolder: string; encryption: boolean } | null>(null)
  const { error, run } = useAction()
  useEffect(() => { void call('app.info').then(setInfo) }, [])
  const set = (change: Partial<SettingsType>) => void run(async () => onSettings(await call('settings.set', { ...settings, ...change })))
  return (
    <div className="form">
      <label>Theme<select value={settings.theme} onChange={(e) => set({ theme: e.target.value as SettingsType['theme'] })}><option value="system">Same as Windows</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
      <label>Model for new chats<ModelOptions models={models} connections={connections} value={settings.defaultModel ?? ''} onChange={(v) => set({ defaultModel: v || null })} empty="Last used" /></label>
      <label className="check"><input type="checkbox" checked={settings.enterSends} onChange={(e) => set({ enterSends: e.target.checked })} /> Enter sends the message, Shift+Enter starts a new line</label>
      <h3>Keyboard</h3>
      <dl className="keys"><dt>Ctrl+N</dt><dd>New chat</dd><dt>Ctrl+K</dt><dd>Search chats</dd><dt>Ctrl+,</dt><dd>Settings</dd><dt>Ctrl+B</dt><dd>Hide or show the sidebar</dd><dt>Ctrl+.</dt><dd>Stop the reply</dd><dt>Ctrl+L</dt><dd>Go to the message box</dd></dl>
      <VoiceSettings />
      <UpdateSettings />
      <h3>About</h3>
      <p>Zorqel {info?.version}, free and open source under the MIT licence. It collects no usage data. Messages go only to the servers you connect. How it looks for updates is described above.</p>
      <p className="hint">Your data is stored in <span className="mono">{info?.dataFolder}</span></p>
      <p className="hint">Keys are encrypted for your Windows account. This protects them from other users of this device, but not from harmful software running under your own account.</p>
      {info && !info.encryption && <p className="error">Windows encryption is not available, so keys cannot be saved.</p>}
      <ErrorText text={error} />
    </div>
  )
}

/** The models that matter, and always the one in use. */
export const pickable = (models: Model[], inUse: string | null | undefined): Model[] => models.filter((m) => !m.hidden || m.id === inUse)

export function ModelOptions({ models: list, connections, value, onChange, empty, label }: { models: Model[]; connections: Connection[]; value: string; onChange: (v: string) => void; empty: string; label?: string }) {
  const models = pickable(list, value)
  return (
    <select aria-label={label} value={models.some((m) => m.id === value) ? value : ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">{empty}</option>
      {connections.map((c) => <optgroup key={c.id} label={c.name}>{models.filter((m) => m.connectionId === c.id).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>)}
    </select>
  )
}

// ---- brain ----

type Numbers = Exclude<keyof BrainSettings, 'notes' | 'rescueAuto' | 'finalCheck' | 'eyes' | 'askFirst'>
const LIMITS: [string, string, [Numbers, string, number, number, number][]][] = [
  ['Cloud spending', 'When a limit is reached, Zorqel sends no more cloud calls. A local main model continues alone. Costs are estimates from known prices, so also set a limit at your provider. Chat is not included.', [
    ['taskUsd', 'Per task, US dollars', 0, 10_000, 0.01], ['dayUsd', 'Per day, US dollars', 0, 10_000, 0.01], ['taskTokens', 'Per task, tokens of models without a known price', 0, 1e9, 1], ['dayTokens', 'Per day, tokens of models without a known price', 0, 1e9, 1]]],
  ['When is a model stuck?', 'Zorqel decides this from its records and not from what a model says. Better test results reset the counters. Slow tokens, lost connections and replies that were cut off do not count.', [
    ['fixAttempts', 'Different fixes after which the same command still fails', 1, 50, 1], ['sameCalls', 'Same tool call with the same input, times', 2, 50, 1], ['sameErrors', 'Same error, times', 2, 50, 1], ['idleMinutes', 'Minutes of its own work without a useful change or a better test result', 0.5, 600, 0.5], ['unfinished', 'Says it is finished while required tests fail or did not run, times', 1, 20, 1]]],
  ['Sandbox', 'Limits for each command and program. They also count for every process it starts. Zorqel tries out programs in there, never directly in your Windows. The sandbox is made by Microsoft and sends diagnostic events to Microsoft that cannot be turned off: that it started or ended, the kind of error, the exit code and the duration, but no commands, file names or output.', [
    ['runMinutes', 'Time for one command, minutes', 0.5, 600, 0.5], ['runMemoryMb', 'Memory, MB', 256, 1_000_000, 1], ['runProcesses', 'Processes at the same time', 5, 5000, 1]]],
  ['Long thinking', 'Thinking takes time on a local model, and it is not lost. At the limit the model must act. If it only thinks again after that, it counts as stuck.', [
    ['thinkingPart', 'Thinking in one go before a llama.cpp model must write or act, tokens', 500, 1e6, 1], ['thinkingTokens', 'Thinking without an answer or action, tokens', 500, 1e6, 1], ['thinkingMinutes', 'Thinking without an answer or action, minutes', 0.5, 240, 0.5]]]
]

function BrainTab({ settings, onSettings, models, connections }: Props) {
  const text = ({ notes: _n, rescueAuto: _r, finalCheck: _f, eyes: _e, askFirst: _a, ...rest }: BrainSettings) => Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, String(v)])) as Record<Numbers, string>
  const [values, setValues] = useState(() => text(settings.brain))
  const [notes, setNotes] = useState(settings.brain.notes)
  const [auto, setAuto] = useState(settings.brain.rescueAuto)
  const [final, setFinal] = useState(settings.brain.finalCheck)
  const [askFirst, setAskFirst] = useState(settings.brain.askFirst)
  const [eyes, setEyes] = useState(settings.brain.eyes)
  const [saved, setSaved] = useState(false)
  const { busy, error, run } = useAction()
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); void run(async () => { onSettings(await call('settings.set', { ...settings, brain: { ...(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Number(v)])) as Record<Numbers, number>), notes, rescueAuto: auto, finalCheck: final, eyes, askFirst } })); setSaved(true) }) }}>
      <section className="form"><h3>Rescue mode</h3>
        <p className="hint">The main model works alone. When it is stuck, Zorqel sends one short report to the rescue model and turns the answer into one message. You choose the rescue model next to the message box.</p>
        <label>When the model is stuck<select value={auto ? 'auto' : 'ask'} onChange={(e) => { setSaved(false); setAuto(e.target.value === 'auto') }}><option value="auto">Ask the rescue model automatically</option><option value="ask">Ask me first</option></select></label>
        <label>Rescues per task<input type="number" required min={0} max={50} step={1} value={values.rescues} onChange={(e) => { setSaved(false); setValues({ ...values, rescues: e.target.value }) }} /></label>
        <label className="check"><input type="checkbox" checked={final} onChange={(e) => { setSaved(false); setFinal(e.target.checked) }} />Final check: after all tests pass, ask the rescue model once for requirements that still fail</label>
        <p className="hint">Each claim comes with a small test. You see it first, and it runs in a temporary copy of the project, in the sandbox. Only a test that really fails reaches the main model.</p>
      </section>
      <section className="form"><h3>Your choices</h3>
        <label className="check"><input type="checkbox" checked={askFirst} onChange={(e) => { setSaved(false); setAskFirst(e.target.checked) }} />Ask me before new work when something important is open, such as the programming language</label>
        <p className="hint">The model proposes alternatives and recommends one. You decide, or leave it to the model. For repairs and small changes it does not ask.</p>
      </section>
      <section className="form"><h3>Trying out the result</h3>
        <p className="hint">When a program, game or website is finished, Zorqel starts it in its sandbox. You see and hear nothing of it. The model uses it, looks at pictures of it, and checks what you asked for. The result is shown next to the task.</p>
        <label>If the main model cannot see pictures, this model looks at them<ModelOptions models={models.filter((m) => m.images === 'yes')} connections={connections} value={eyes ?? ''} onChange={(v) => { setSaved(false); setEyes(v || null) }} empty="Nobody" /></label>
        <p className="hint">Only models that are known to see pictures are listed. "Check" next to a model under Connections finds out. A cloud model gets the pictures and the list of checks, after you agreed for the project.</p>
      </section>
      {LIMITS.map(([title, text, fields]) => <section key={title} className="form"><h3>{title}</h3><p className="hint">{text}</p>
        {fields.map(([key, label, min, max, step]) => <label key={key}>{label}<input type="number" required min={min} max={max} step={step} value={values[key]} onChange={(e) => { setSaved(false); setValues({ ...values, [key]: e.target.value }) }} /></label>)}</section>)}
      <section className="form"><h3>Project notes</h3>
        <label>Room for notes that are added to a task, tokens<input type="number" required min={100} max={8000} value={values.noteTokens} onChange={(e) => { setSaved(false); setValues({ ...values, noteTokens: e.target.value }) }} /></label>
        <label className="check"><input type="checkbox" checked={notes} onChange={(e) => { setSaved(false); setNotes(e.target.checked) }} />Save lessons from verified fixes as project notes, and let the model use them in later tasks</label>
        <p className="hint">The model gets at most three fitting notes and general lessons per task. It can look up more by kind when it needs them. General lessons are only used after you approve them. Notes are text on this device. They are only given to a model as background. Zorqel never trains or changes a model with them, in line with the providers' terms as we read them.</p>
      </section>
      <ErrorText text={error} />
      <div className="row"><button className="primary" disabled={busy}>Save</button><button type="button" onClick={() => { setSaved(false); setValues(text(BRAIN_DEFAULTS)); setNotes(BRAIN_DEFAULTS.notes); setAuto(BRAIN_DEFAULTS.rescueAuto); setFinal(BRAIN_DEFAULTS.finalCheck); setEyes(BRAIN_DEFAULTS.eyes); setAskFirst(BRAIN_DEFAULTS.askFirst) }}>Fill in the defaults</button>{saved && <span className="hint" role="status">Saved</span>}</div>
    </form>
  )
}
