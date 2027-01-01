import { useEffect, useId, useState } from 'react'
import { checkLoad, chosenLoad, LOAD_FIELDS, loadText, RECOMMENDED, sameLoad, type LoadField, type LoadKey, type LoadSettings, type Measured } from '../../shared/load'
import type { StrataState } from '../../shared/types'
import { call, formatSize } from './api'
import { ErrorText, useAction } from './ui'

const GROUPS = ['Answers', 'Memory', 'Pictures', 'Drafting', 'Running'] as const
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`

/** How the built-in model is loaded: the settings most people need, and the rest under Expert settings. */
export function LoadPart({ state }: { state: StrataState }) {
  const [form, setForm] = useState<LoadSettings>(state.settings)
  const [expert, setExpert] = useState(false)
  const { busy, error, run } = useAction()
  const saved = JSON.stringify(state.settings)
  useEffect(() => { setForm(JSON.parse(saved)) }, [saved])
  const { can } = state, working = busy || ['installing', 'starting', 'stopping'].includes(state.phase), changed = !sameLoad(form, state.settings), stopped = state.phase === 'stopped'
  const set = (key: LoadKey, value: unknown) => setForm((f) => ({ ...f, [key]: value }) as LoadSettings)
  const ahead = can.engine === 'q4_lite' || can.engine === 'strata'
  // Some engines only know drafting on or off.
  const shape = (f: LoadField): LoadField => (f.key === 'drafting' ? { ...f, hint: ahead ? f.hint : 'A small extra model guesses the next tokens, and the model checks them.', choices: ahead ? f.choices! : [[0, 'Off'], [2, 'On']] } : f)
  const fits = (f: LoadField) => can.fields.includes(f.key) && (f.group !== 'Drafting' && f.key !== 'drafting' ? true : can.drafting > 0) && (f.group !== 'Pictures' && f.key !== 'pictures' ? true : !!can.pictures)
  const save = (s: LoadSettings) => void run(async () => { checkLoad(s); await call('strata.settings', s as unknown as Record<string, string | number | boolean | null>) })
  const wantsPictures = form.pictures !== 'off', perToken = can.perToken?.[form.memory ?? (can.engine === 'q4_lite' ? 'int8' : 'fp16')], context = form.context ?? can.context
  const standard: Partial<Record<LoadKey, string>> = { context: can.context.toLocaleString('en-US'), drafting: ahead ? `${can.drafting} ahead` : can.engine === 'inkling2' ? 'when it is faster' : 'on', pictures: can.engine === 'glimmer' ? 'the engine decides' : 'the graphics card', memory: 'normal', answers: 'one' }
  const field = (f: LoadField) => <Field key={f.key} field={shape(f)} value={form[f.key]} standard={standard[f.key]} onChange={(v) => set(f.key, v)} />
  return (
    <section className="card" aria-label="Load settings">
      <header><div><h2>Load settings</h2><p className="hint">How the model is loaded on this device. "Recommended" fits most people.</p></div></header>
      {state.less.length > 0 && <p className="warn" role="status">It runs with less than planned: {state.less.join(', ')}.</p>}
      <div className="grid setup">{LOAD_FIELDS.filter((f) => f.group === 'Main' && fits(f)).map(field)}</div>
      {perToken && <p className="hint">A full conversation takes about {gb(perToken * context)} of memory. What does not fit on the graphics card goes into the normal memory, which is slower.</p>}
      {wantsPictures && !!can.pictures?.size && <p className="hint">The part for pictures is downloaded first: {formatSize(can.pictures.size)} from Hugging Face.</p>}
      <details open={expert} onToggle={(e) => setExpert(e.currentTarget.open)}><summary>Expert settings</summary>{expert && <Expert form={form} saved={saved} fits={fits} field={field} onForm={setForm} />}</details>
      <ErrorText text={error} />
      {/* The same as at the top of the page, but next to the button that caused it. */}
      {(state.phase === 'installing' || state.phase === 'starting') && <p role="status">{state.text}{state.total > 0 && ` ${Math.floor((state.done / state.total) * 100)}%`}</p>}
      {state.phase === 'failed' && <p className="error">{state.text}</p>}
      {state.phase === 'failed' && state.worked && !sameLoad(state.worked, state.settings) && <div className="row"><button type="button" className="primary" disabled={working} onClick={() => save(state.worked!)}>Use the last settings that worked</button></div>}
      <div className="row">
        <button type="button" className="primary" disabled={working || !changed} onClick={() => save(form)}>{stopped ? 'Save' : 'Save and reload'}</button>
        <button type="button" disabled={working || !changed} onClick={() => setForm(state.settings)}>Undo changes</button>
        <button type="button" disabled={working || sameLoad(form, RECOMMENDED)} onClick={() => setForm(RECOMMENDED)}>Reset settings</button>
      </div>
      {changed && <p className="hint">{stopped ? 'Used the next time you start the model.' : 'Loading again takes up to a minute, and stops an answer that is being written.'}</p>}
      <SpeedPart state={state} working={working} changed={changed} />
    </section>
  )
}

function Field({ field: f, value, standard, onChange }: { field: LoadField; value: string | number | boolean | null; standard: string | undefined; onChange: (v: string | number | boolean | null) => void }) {
  const own = value !== null && !f.choices?.some(([v]) => v === value), hint = useId()
  return (
    <label>{f.label}
      {f.choices
        ? <select aria-label={f.label} value={value === null ? '' : JSON.stringify(value)} aria-describedby={hint} onChange={(e) => onChange(e.target.value === '' ? null : JSON.parse(e.target.value))}>
            <option value="">{standard ? `Recommended (${standard})` : 'Recommended'}</option>
            {f.choices.map(([v, text]) => <option key={String(v)} value={JSON.stringify(v)}>{text}</option>)}
            {own && <option value={JSON.stringify(value)}>{loadText(f, value)}</option>}
          </select>
        : <input type="number" aria-label={f.label} min={f.min} max={f.max} step={f.whole ? 1 : 'any'} value={value === null ? '' : Number(value)} placeholder="Recommended" aria-describedby={hint} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />}
      <span id={hint} className="hint">{f.hint}</span>
    </label>
  )
}

function Expert({ form, saved, fits, field, onForm }: { form: LoadSettings; saved: string; fits: (f: LoadField) => boolean; field: (f: LoadField) => React.ReactNode; onForm: (s: LoadSettings) => void }) {
  const [asText, setAsText] = useState(false)
  const [search, setSearch] = useState('')
  const words = search.trim().toLowerCase(), shown = LOAD_FIELDS.filter((f) => f.group !== 'Main' && fits(f) && `${f.label} ${f.key} ${f.group} ${f.hint}`.toLowerCase().includes(words))
  return (
    <div className="expert">
      <div className="row">
        <button type="button" aria-pressed={!asText} onClick={() => setAsText(false)}>Parameters</button><button type="button" aria-pressed={asText} onClick={() => setAsText(true)}>JSON</button>
        {!asText && <input type="search" className="grow" aria-label="Search parameters" placeholder="Search parameters…" value={search} onChange={(e) => setSearch(e.target.value)} />}
      </div>
      {asText ? <AsText key={saved} form={form} onForm={onForm} /> : <>
        <p className="hint">An empty field means "Recommended". What you choose for the model under Connections, with "Set up", counts more than the values for answers here.</p>
        {GROUPS.map((g) => { const list = shown.filter((f) => f.group === g); return list.length > 0 && <div key={g} role="group" aria-label={g}><h3>{g}</h3><div className="grid setup">{list.map(field)}</div></div> })}
        {!shown.length && <p className="hint">Nothing found.</p>}
      </>}
    </div>
  )
}

/** The same settings as text, to copy or to paste. It knows exactly what the fields know. */
function AsText({ form, onForm }: { form: LoadSettings; onForm: (s: LoadSettings) => void }) {
  const [text, setText] = useState(() => JSON.stringify(chosenLoad(form), null, 2))
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null)
  const take = () => {
    try { onForm(checkLoad(JSON.parse(text || '{}'))); setNote({ bad: false, text: 'Taken over. Now save the settings.' }) } catch (e) { setNote({ bad: true, text: e instanceof SyntaxError ? 'This is not valid JSON.' : (e as Error).message }) }
  }
  return (
    <>
      <label>Settings that differ from the recommended ones<textarea rows={8} className="mono" spellCheck={false} value={text} onChange={(e) => { setText(e.target.value); setNote(null) }} /></label>
      <div className="row"><button type="button" onClick={take}>Use this text</button></div>
      {note && (note.bad ? <ErrorText text={note.text} /> : <p className="hint" role="status">{note.text}</p>)}
    </>
  )
}

const about = (s: Measured) => { const list = LOAD_FIELDS.filter((f) => s.settings[f.key] !== null).map((f) => `${f.label}: ${loadText(f, s.settings[f.key])}`); return `${list.join(', ') || 'Recommended'}${s.lowered ? ' (with less, because memory was short)' : ''}` }
const rate = (n: number) => Math.round(n).toLocaleString('en-US')

function SpeedPart({ state, working, changed }: { state: StrataState; working: boolean; changed: boolean }) {
  const { busy, error, run } = useAction()
  return (
    <div className="speed">
      <div className="row"><h3>Speed on this device</h3><span className="grow" /><button type="button" disabled={working || busy || state.phase !== 'ready' || changed} onClick={() => void run(() => call('strata.speed'))}>{busy ? 'Testing…' : 'Test speed'}</button></div>
      <p className="hint">{changed ? 'Save the settings first.' : 'Takes about half a minute, with five short questions. Do not use the model during that time. Change a setting and test again to compare.'}</p>
      <ErrorText text={error} />
      {state.speeds.length > 0 && <div className="table"><table><thead><tr><th>Settings</th><th>Writes code</th><th>Writes text</th><th>Reads</th></tr></thead><tbody>
        {state.speeds.map((s) => <tr key={s.at}><td>{about(s)}<span className="hint"> {new Date(s.at).toLocaleString()}</span></td><td>{rate(s.code)}</td><td>{rate(s.text)}</td><td>{rate(s.reading)}</td></tr>)}
      </tbody></table><p className="hint">In tokens per second. Higher is faster.</p></div>}
    </div>
  )
}
