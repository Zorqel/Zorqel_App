import { useEffect, useState } from 'react'
import type { StrataChoice, StrataOffer, StrataPart, StrataState } from '../../shared/types'
import { call, formatSize, formatTime } from './api'
import { LoadPart } from './LoadSettings'
import { MonitorCard } from './Monitor'
import { FITS, LevelIcon, Picker } from './Picker'
import { SharePart } from './Share'
import { Dialog, ErrorText, useAction } from './ui'

export function useStrata(): StrataState | null {
  const [state, setState] = useState<StrataState | null>(null)
  useEffect(() => { void call('strata.get').then(setState, () => {}); return window.zorqel.onEvent((e) => { if (e.type === 'strata') setState(e.state) }) }, [])
  return state
}

/** Settings: the models that Zorqel runs itself. */
export function LocalModels() {
  const state = useStrata()
  const [choices, setChoices] = useState<StrataChoice[]>([])
  const [picked, setPicked] = useState<string | null>(null)
  const news = state && JSON.stringify([state.installed, state.chosen, state.pending])
  useEffect(() => { if (news) void call('strata.models').then(setChoices, () => {}) }, [news])
  if (!state) return null
  const working = state.phase === 'installing' && !state.version, begin = choices.find((c) => c.id === state.id), fresh = (begin && begin.level !== 'well' && begin.level !== 'slow' && choices.find((c) => c.recommended)?.id) || state.id
  const id = working ? state.id : picked ?? state.chosen ?? state.pending ?? fresh, choice = choices.find((c) => c.id === id)
  const first = !state.chosen && state.phase !== 'none'
  return (
    <div className="form local">
      <h3>A model on this PC</h3>
      <p className="hint">Zorqel can run a model itself, for Chat and for Brain. It costs nothing, and after the download it works without internet. You do not need this when your models run somewhere else.</p>
      {choices.length > 1 ? <Chooser choices={choices} id={id} disabled={working} onChoose={setPicked} /> : !choices.length && <p className="hint" role="status">Looking at this PC…</p>}
      {working || (first && id === state.id) ? <Installing state={state} />
        : id === state.chosen ? <><Installed state={state} /><LoadPart key={state.id} state={state} /><MonitorCard /></>
        : choice?.installed ? <Other choice={choice} state={state} />
        : <Offer key={id} id={id} choice={choice} said={state.pending === id ? state.text : ''} busyNow={['installing', 'starting', 'stopping'].includes(state.phase)} />}
      {state.chosen && <SharePart model={state.name} />}
    </div>
  )
}

/** Two menus: the model, and its version. The icons are worked out from the graphics card and the memory of this PC. */
function Chooser({ choices, id, disabled, onChoose }: { choices: StrataChoice[]; id: string; disabled: boolean; onChoose: (id: string) => void }) {
  const now = choices.find((c) => c.id === id) ?? choices[0]!, models = choices.filter((c, i) => choices.findIndex((x) => x.group === c.group) === i), versions = choices.filter((c) => c.group === now.group)
  const start = (group: string) => { const list = choices.filter((c) => c.group === group); return (list.find((c) => c.installed) ?? list.find((c) => c.recommended) ?? list[0]!).id }
  const tags = (c: StrataChoice) => [...(c.recommended ? ['Recommended'] : []), ...(c.installed ? ['Installed'] : c.begun ? ['Not finished'] : [])]
  return (
    <div className="card" role="group" aria-label="Choose a model">
      <Picker label="Model" value={now.group} disabled={disabled} onChoose={(g) => onChoose(start(g))} items={models.map((m) => ({ value: m.group, label: m.model, tags: choices.some((c) => c.group === m.group && c.installed) ? ['Installed'] : [] }))} />
      <Picker label="Version" value={now.id} disabled={disabled} onChoose={onChoose} items={versions.map((c) => ({ value: c.id, label: c.label, about: c.about, tags: tags(c), size: formatSize(c.bytes), level: c.level }))} />
      <div className="fits">{(['well', 'slow', 'too_big'] as const).map((l) => <span key={l}><LevelIcon level={l} />{FITS[l]}</span>)}</div>
      <p className="hint">Worked out from the graphics card and the memory of this PC. Larger versions are more exact.</p>
    </div>
  )
}

/** Installed, but another one is in use. */
function Other({ choice, state }: { choice: StrataChoice; state: StrataState }) {
  const [removing, setRemoving] = useState(false)
  const { busy, error, run } = useAction()
  const working = busy || ['installing', 'starting', 'stopping'].includes(state.phase)
  return (
    <section className="card" aria-label="An installed model">
      <h2>{choice.name}, {choice.label}</h2>
      <p>It is installed. {state.name}, {state.build} is in use now, and only one can be loaded at a time.</p>
      <ErrorText text={error} />
      <div className="row"><button type="button" className="primary" disabled={working} onClick={() => void run(() => call('strata.use', choice.id))}>Use this model</button><button type="button" className="danger" disabled={working} onClick={() => setRemoving(true)}>Delete</button></div>
      <p className="hint">Changing takes up to a minute, and stops an answer that is being written. Choose the new one in Chat and in Brain too.</p>
      {removing && <Remove title={`Delete ${choice.name}, ${choice.label}`} last={false} own onClose={() => setRemoving(false)} onYes={(files) => void run(() => call('strata.remove', { files, id: choice.id }))} />}
    </section>
  )
}

function Part({ part, use }: { part: StrataPart; use: string }) {
  return (
    <li><strong>{part.name}</strong><span>{part.size === null ? 'Size not known' : part.size ? formatSize(part.size) : 'Nothing to download'}</span>
      <p>{use} Made by {part.by}. Licence: {part.licence}. <button type="button" className="link" onClick={() => void call('app.openLink', part.page).catch(() => {})}>See its page</button></p></li>
  )
}

function Offer({ id, choice, said, busyNow }: { id: string; choice: StrataChoice | undefined; /** Why its installation is not done. */ said: string; busyNow: boolean }) {
  const [reuse, setReuse] = useState(false)
  const [folders, setFolders] = useState<{ get: string | null; reuse: string | null }>({ get: null, reuse: null })
  const [offer, setOffer] = useState<StrataOffer | null>(null)
  const { busy, error, run, setError } = useAction()
  const [removing, setRemoving] = useState(false)
  const folder = reuse ? folders.reuse : folders.get
  useEffect(() => {
    let old = false
    call('strata.offer', { folder, reuse, id }).then((o) => { if (!old) setOffer(o) }, (e: Error) => { if (!old) setError(e.message) })
    return () => { old = true }
  }, [folder, reuse, id])
  if (!offer) return error ? <ErrorText text={error} /> : <p className="hint" role="status">Checking this PC…</p>
  const pick = () => void run(async () => {
    const p = await call('strata.pick', { reuse, id })
    if (!p) return
    setFolders((x) => ({ ...x, [p.reuse ? 'reuse' : 'get']: p.folder }))
    setReuse(p.reuse)
  })
  const fits = offer.level === 'well' || offer.level === 'slow'
  return (
    <section className="card" aria-label={offer.model.name}>
      <header><div><h2>{offer.model.name}</h2><p className="hint">{offer.reason}</p></div>
        <LevelIcon level={offer.level} /></header>
      {fits && !offer.tested && <p className="hint">The files are checked, but nobody has run this version with Zorqel on such a graphics card yet. If it does not start, the model you have now goes on.</p>}
      {said && <p className="warn" role="status">{said}</p>}
      {fits && offer.note && <p role="status">{offer.note}</p>}
      {fits && <>
        <fieldset><legend>Model files</legend>
          <label className="check"><input type="radio" name="files" checked={!reuse} onChange={() => setReuse(false)} /> Download them</label>
          <label className="check"><input type="radio" name="files" checked={reuse} onChange={() => setReuse(true)} /> Use files that I already have</label>
          <div className="row"><span className="mono">{reuse && !folder ? 'No folder chosen yet' : offer.folder}</span><button type="button" disabled={busy} onClick={pick}>{reuse ? 'Choose the folder' : 'Choose another place'}</button></div>
          {reuse && folder && <p role="status"><strong>The model is already here.</strong> It does not have to be downloaded.</p>}
          {reuse && <p className="hint">It must be exactly the same version of the model. Zorqel checks the files, and only reads them. The window for choosing a folder shows no files, so it can look empty.</p>}
        </fieldset>
        <ul className="parts">
          <Part part={offer.model} use="The model itself." />
          {offer.parts.map((p) => <Part key={p.name} part={p} use={p.name.includes('pictures') ? 'Lets the model see pictures. You can turn it off later.' : 'Guesses ahead, which can make answers faster. You can turn it off later.'} />)}
          <Part part={offer.engine} use="The engine that runs the model. Zorqel uses nothing else of it." />
        </ul>
        <p className="hint">The engine goes to <span className="mono">{offer.home}</span> and needs up to {formatSize(offer.needs)} there. Everything is checked before it is used. The files come from Hugging Face and GitHub, which see your internet address.</p>
        {offer.problem && !(reuse && !folder) && <p className="error" role="alert">{offer.problem}</p>}
        <ErrorText text={error} />
        <div className="row"><button type="button" className="primary" disabled={busy || busyNow || !!offer.problem || (reuse && !folder)} onClick={() => void run(() => call('strata.install', choice?.begun ? null : { folder, reuse, id }))}>{choice?.begun ? 'Continue the installation' : 'Install'}</button>{choice?.begun && <button type="button" className="danger" disabled={busy || busyNow} onClick={() => setRemoving(true)}>Cancel the installation</button>}<span className="hint">You can pause the download. It asks nothing more.</span></div>
      </>}
      {removing && <Remove title="Cancel the installation" last={false} own cancel="Back" onClose={() => setRemoving(false)} onYes={(files) => void run(() => call('strata.remove', { files, id }))} />}
    </section>
  )
}

function Progress({ state }: { state: StrataState }) {
  const part = state.total ? state.done / state.total : null
  return (
    <div role="status" className="progress"><p>{state.text || 'Working…'}</p>
      {state.text === 'Preparing the model' && <p className="hint">This takes a few minutes, and happens only once.</p>}
      {part === null ? <progress aria-label={state.text} /> : <progress aria-label={state.text} value={part} />}
      {part !== null && <p className="hint">{formatSize(state.done)} of {formatSize(state.total)} ({Math.floor(part * 100)}%){state.left !== null && state.left > 0 && `, about ${formatTime(Math.max(60, state.left) * 1000).replace(/ min .*/, ' min')} left`}</p>}</div>
  )
}

/** Not finished yet: running, paused or failed. */
function Installing({ state }: { state: StrataState }) {
  const [removing, setRemoving] = useState(false)
  const { busy, error, run } = useAction()
  const idle = state.phase === 'paused' || state.phase === 'failed'
  return (
    <section className="card" aria-label="Installation">
      <h2>{state.phase === 'failed' ? 'The installation did not finish' : idle ? 'The installation is paused' : 'Installing'}</h2>
      {!idle && <Progress state={state} />}
      {state.phase === 'failed' && <p className="error" role="alert">{state.text}</p>}
      {state.phase === 'paused' && <p className="hint">What is already downloaded stays, also when you close Zorqel.</p>}
      <ErrorText text={error} />
      <div className="row">
        {/* It failed before anything was written, so there is nothing to go on with. */}
        {idle && !state.folder ? <button type="button" className="primary" disabled={busy} onClick={() => void run(() => call('strata.remove', { files: false }))}>Choose again</button>
          : idle ? <button type="button" className="primary" disabled={busy} onClick={() => void run(() => call('strata.install', null))}>{state.phase === 'failed' ? 'Try again' : 'Continue'}</button>
          : <button type="button" disabled={busy} onClick={() => void run(() => call('strata.stop'))}>{busy ? 'Pausing…' : 'Pause'}</button>}
        {idle && state.folder && <button type="button" className="danger" disabled={busy} onClick={() => setRemoving(true)}>Cancel the installation</button>}
      </div>
      {removing && <Remove title="Cancel the installation" last own={state.own} cancel="Back" onClose={() => setRemoving(false)} onYes={(files) => void run(() => call('strata.remove', { files, id: state.id }))} />}
    </section>
  )
}

const PHASE: Partial<Record<StrataState['phase'], [string, string]>> = {
  ready: ['Ready', 'It is loaded and answers at once.'],
  asleep: ['Not loaded', 'It takes no memory now, and loads by itself with your next message. That can take a minute.'],
  stopped: ['Stopped', 'It takes no memory, and does not load until you start it.'],
  stopping: ['Stopping', 'It gives the memory back.']
}
const TIMES = [5, 15, 30, 60]

function Installed({ state }: { state: StrataState }) {
  const [removing, setRemoving] = useState(false)
  const { busy, error, run } = useAction()
  const [name, about] = PHASE[state.phase] ?? [state.phase === 'failed' ? 'Not running' : 'Loading', '']
  const working = ['installing', 'starting', 'stopping'].includes(state.phase)
  return (
    <section className="card" aria-label="The model on this PC">
      <header><div><h2>{state.name}, {state.build}</h2><p className="hint">Choose it in Chat or Brain, in the list of models under "Built-in model". Engine: Strata {state.version}.</p></div><span className={`tag ${state.phase === 'ready' ? 'allowed' : state.phase === 'failed' ? 'not_allowed' : ''}`}>{name}</span></header>
      {working && state.phase !== 'stopping' ? <Progress state={state} /> : state.phase === 'failed' ? <p className="error" role="alert">{state.text}</p> : <><p>{about}</p>{state.text && <p className="warn" role="status">{state.text}</p>}</>}
      {state.lowered && <p className="warn">Memory was short, so it runs with lower settings. It may remember less of a long conversation, or be slower.</p>}
      <div className="row">
        {/* Its result is shown above, so it is not awaited here and can be stopped. */}
        {['stopped', 'asleep', 'failed'].includes(state.phase) && <button type="button" className="primary" disabled={busy} onClick={() => void call('strata.start').catch(() => {})}>{state.phase === 'asleep' ? 'Load now' : 'Start'}</button>}
        {state.phase !== 'stopped' && state.phase !== 'stopping' && <button type="button" disabled={busy} onClick={() => void run(() => call('strata.stop'))}>Stop</button>}
        {state.phase === 'ready' && <button type="button" disabled={busy} onClick={() => void run(() => call('strata.restart'))}>Restart</button>}
        {!working && state.newer && <button type="button" disabled={busy} onClick={() => void run(() => call('strata.install', null))}>Get engine {state.newer}</button>}
        {!working && state.previous && <button type="button" disabled={busy} onClick={() => void run(() => call('strata.back'))}>Go back to engine {state.previous}</button>}
        {!working && <button type="button" className="danger" disabled={busy} onClick={() => setRemoving(true)}>Delete</button>}
      </div>
      <ErrorText text={error} />
      <label>Take it out of memory after
        <select value={state.idleMinutes} onChange={(e) => { const n = Number(e.target.value); void run(() => call('strata.idle', n)) }}>
          {[...new Set([...TIMES, state.idleMinutes])].filter(Boolean).sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} minutes without use</option>)}<option value={0}>Never</option>
        </select>
        <span className="hint">It loads again with your next message. It always stays while Brain works on a task.</span></label>
      <dl className="facts"><div><dt>Model files</dt><dd className="mono">{state.folder}</dd></div><div><dt>They belong to</dt><dd>{state.own ? 'Zorqel' : 'You. Zorqel only reads them.'}</dd></div></dl>
      {removing && <Remove title="Delete the model on this PC" last={state.installed.length < 2} own={state.own} onClose={() => setRemoving(false)} onYes={(files) => void run(() => call('strata.remove', { files, id: state.id }))} />}
    </section>
  )
}

function Remove({ title, last, own, cancel = 'Cancel', onYes, onClose }: { title: string; /** No other model is left then. */ last: boolean; own: boolean; cancel?: string; onYes: (files: boolean) => void; onClose: () => void }) {
  const [files, setFiles] = useState(true)
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{last ? 'This deletes the engine with everything it wrote.' : 'This deletes what the engine prepared for this model. Your other models stay.'} Your chats and projects stay.</p>
      {own ? <label className="check"><input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} /> Also delete the model files that Zorqel downloaded</label> : <p className="hint">Your own model files stay.</p>}
      <footer><button type="button" data-focus onClick={onClose}>{cancel}</button><button type="button" className="danger" onClick={() => { onYes(files); onClose() }}>Delete</button></footer>
    </Dialog>
  )
}

/** In the sidebar while something takes long. */
export function LocalNotice({ onOpen }: { onOpen: () => void }) {
  const state = useStrata()
  if (!state || !['installing', 'starting'].includes(state.phase)) return null
  const loading = state.version && state.phase === 'starting'
  return <button type="button" className="update" onClick={onOpen}><strong>{loading ? 'Loading the model' : 'Installing the model'}</strong><span role="status">{loading ? 'This can take a minute.' : state.total ? `${state.text} ${Math.floor((state.done / state.total) * 100)}%` : state.text}</span></button>
}
