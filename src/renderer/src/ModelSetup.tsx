import { useCallback, useEffect, useState } from 'react'
import { agentContext, fieldsFor, limitWarning, NO_SETUP, reasoningLevels, SETUP_PRESETS, type ModelSetup, type ServerInfo, type SetupField } from '../../shared/setup'
import { BUILT_IN, type Connection, type Model } from '../../shared/types'
import { call, formatCount } from './api'
import { RemoteMonitor } from './Monitor'
import { Dialog, ErrorText, useAction } from './ui'

type NumberField = Exclude<SetupField, 'reasoning' | 'preserve'>
const NUMBERS: [NumberField, string, number, number, number | 'any', string][] = [
  ['temperature', 'Temperature', 0, 5, 'any', 'Higher is more varied'], ['topP', 'Top P', 0, 1, 'any', 'Share of likely words to choose from'], ['topK', 'Top K', 0, 10_000, 1, 'Number of likely words, 0 is no limit'],
  ['minP', 'Min P', 0, 1, 'any', 'Drops very unlikely words'], ['presence', 'Presence penalty', -2, 2, 'any', 'Higher repeats less'], ['maxTokens', 'Maximum output tokens', 1, 1e7, 1, 'With thinking included'], ['contextLimit', 'Agent context limit', 1024, 1e8, 1, 'Brain shortens a conversation before this size']
]
const LEVEL: Record<string, string> = { off: 'Off', on: 'On', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum' }

/** How one model is used: values for each request, the user's own prompt, and what its server says about itself. */
export function SetupDialog({ model, connection, reload, onClose }: { model: Model; connection: Connection; reload: () => Promise<void>; onClose: () => void }) {
  const [setup, setSetup] = useState<ModelSetup>(model.setup)
  const [info, setInfo] = useState<ServerInfo | null>(null)
  const { busy, error, run } = useAction()
  const fields = fieldsFor(connection.type, model.reasoning === 'yes'), set = (change: Partial<ModelSetup>) => setSetup((s) => ({ ...s, ...change }))
  const levels = [...new Set([...reasoningLevels(connection.type, model.modelId), ...(info?.levels ?? []), ...(setup.reasoning ? [setup.reasoning] : [])])]
  const presets = SETUP_PRESETS.filter((p) => p.fits(model.modelId)), others = SETUP_PRESETS.filter((p) => !presets.includes(p))
  const apply = (id: string) => { const p = SETUP_PRESETS.find((x) => x.id === id); if (p) set(p.values) }
  const warning = limitWarning({ ...model, setup }), prompt = setup.prompt, setPrompt = (change: Partial<ModelSetup['prompt']>) => set({ prompt: { ...prompt, ...change } })
  return (
    <Dialog title={`Set up ${model.name}`} wide onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await call('models.setup', { id: model.id, setup }); await reload(); onClose() }) }}>
        <h3>Values for each request</h3>
        <p className="hint">An empty field means "use server value": Zorqel then sends nothing. The values hold in Chat and in Brain.</p>
        {connection.type === 'custom' && <label>Preset<select value="" onChange={(e) => apply(e.target.value)}><option value="">Fill in values from a model's official page</option>
          {presets.length > 0 && <optgroup label="For this model">{presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
          <optgroup label={presets.length ? 'For other models' : 'Made for these models'}>{others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup></select></label>}
        <div className="grid setup">
          {NUMBERS.filter(([k]) => fields.includes(k)).map(([key, label, min, max, step, help]) => (
            <label key={key}>{label}<input type="number" min={min} max={max} step={step} value={setup[key] ?? ''} placeholder={key === 'contextLimit' ? (model.contextSize ? `Server: ${formatCount(model.contextSize)}` : 'Unknown') : 'Use server value'} onChange={(e) => set({ [key]: e.target.value === '' ? null : Number(e.target.value) })} /><span className="hint">{help}</span></label>
          ))}
          {fields.includes('reasoning') && <label>Reasoning level<select value={setup.reasoning ?? ''} onChange={(e) => set({ reasoning: e.target.value || null })}><option value="">Use server value</option>{levels.map((l) => <option key={l} value={l}>{LEVEL[l] ?? l}</option>)}</select><span className="hint">Works if the model knows it</span></label>}
          {fields.includes('preserve') && <label>Keep earlier reasoning<select value={setup.preserve === null ? '' : setup.preserve ? 'yes' : 'no'} onChange={(e) => set({ preserve: e.target.value === '' ? null : e.target.value === 'yes' })}><option value="">Use server value</option><option value="yes">Yes, send it back</option><option value="no">No, leave it out</option></select><span className="hint">Yes uses more context</span></label>}
        </div>
        {warning && <p className="warn">{warning}</p>}
        {connection.type === 'custom' && <p className="hint">Servers may ignore a value they do not know. Below, "last request" shows what llama.cpp really used.</p>}

        {model.own && <>
          <h3>System prompt</h3>
          <p className="hint">Added after Zorqel's own instructions. It cannot replace tool rules or give permission. The rescue model does not get it.</p>
          <label className="check"><input type="checkbox" checked={prompt.on} onChange={(e) => setPrompt({ on: e.target.checked })} />Use this prompt</label>
          <label>Prompt for this model<textarea rows={5} maxLength={100_000} value={prompt.text} disabled={!prompt.on} onChange={(e) => setPrompt({ text: e.target.value })} /></label>
          <div className="row"><label className="row nowrap">Use in<select value={prompt.chat && prompt.brain ? 'both' : prompt.chat ? 'chat' : 'brain'} disabled={!prompt.on} onChange={(e) => setPrompt({ chat: e.target.value !== 'brain', brain: e.target.value !== 'chat' })}><option value="both">Chat and Brain</option><option value="chat">Chat</option><option value="brain">Brain</option></select></label>
            <TokenCount model={model} text={prompt.text} /><span className="grow" /><button type="button" onClick={() => set({ prompt: NO_SETUP.prompt })}>Restore default</button></div>
          <ServerPanel model={model} onInfo={setInfo} />
        </>}
        <ErrorText text={error} />
        <footer><button type="button" onClick={() => setSetup((s) => ({ ...NO_SETUP, prompt: s.prompt }))}>Use server values</button><span className="grow" /><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button></footer>
      </form>
    </Dialog>
  )
}

function TokenCount({ model, text }: { model: Model; text: string }) {
  const [count, setCount] = useState<{ count: number; exact: boolean } | null>(null)
  useEffect(() => {
    let old = false
    const timer = setTimeout(() => void call('models.tokens', { id: model.id, text }).then((c) => { if (!old) setCount(c) }, () => {}), 500)
    return () => { old = true; clearTimeout(timer) }
  }, [model.id, text])
  const limit = agentContext(model)
  return <span className="hint" role="status">{count && `${count.exact ? '' : '≈ '}${formatCount(count.count)} tokens${limit && count.count ? `, ${(count.count / limit) * 100 < 1 ? 'under 1' : Math.round((count.count / limit) * 100)}% of the context` : ''}`}</span>
}

function ServerPanel({ model, onInfo }: { model: Model; onInfo: (i: ServerInfo) => void }) {
  const [info, setInfo] = useState<ServerInfo | null>(null)
  const { busy, error, run } = useAction()
  const load = useCallback(() => void run(async () => { const i = await call('models.server', model.id); setInfo(i); onInfo(i) }), [model.id, onInfo])
  useEffect(load, [load])
  const facts: [string, string | null][] = info ? [['Model', info.model], ['Context per conversation', info.context === null ? null : `${formatCount(info.context)} tokens`], ['At the same time', info.slots.total === null ? null : `${info.slots.total}${info.slots.busy !== null ? `, ${info.slots.busy} busy` : ''}`], ['State', info.sleeping === null ? null : info.sleeping ? 'Asleep, the next message wakes it' : 'Awake'], ['Version', info.build]] : []
  return (
    <section aria-label="Server info" className="server">
      <div className="row"><h3>Server info</h3><span className="grow" /><button type="button" disabled={busy} onClick={load}>{busy ? 'Reading…' : 'Read again'}</button></div>
      <ErrorText text={error} />
      {info && <>
        {facts.some(([, v]) => v) && <dl className="facts">{facts.map(([k, v]) => v && <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
        {info.settings.length > 0 && <div className="table"><table><thead><tr><th>Setting</th><th>Server start</th><th>Last request</th></tr></thead><tbody>{info.settings.map((s) => <tr key={s.name}><td>{s.name}</td><td>{s.start ?? '–'}</td><td>{s.last ?? '–'}</td></tr>)}</tbody></table></div>}
        {info.problems.map((p) => <p key={p} className="hint">{p}</p>)}
        {!facts.some(([, v]) => v) && <p className="hint">This server does not offer llama.cpp's info pages. Chat and Brain work without them.</p>}
      </>}
      <RemoteMonitor modelRef={model.id} />
      <p className="hint">{model.connectionId === BUILT_IN ? 'Only shown here. You change context, drafting, pictures and memory in Settings, under Models.' : 'Only shown here. Context size, GPU and memory options can only be changed on the device that runs the server.'}</p>
    </section>
  )
}
