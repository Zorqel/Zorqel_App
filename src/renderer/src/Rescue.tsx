import { useState } from 'react'
import type { Connection, Decision, FinalCheck, FinalClaim, Model, Panel, Question, Rescue, RescuePhase, StartCheck, Task, TaskPart } from '../../shared/types'
import { call, formatCost, formatCount } from './api'
import { copy } from './markdown'
import { ModelOptions } from './Settings'
import { Confirm, Dialog, ErrorText, useAction } from './ui'

export const PHASE: Record<RescuePhase, string> = { working: 'Working', stuck: 'Stuck', asking: 'Asking reviewer', trying: 'Trying new approach', solved: 'Solved' }
const STATE: Record<Rescue['state'], string> = { asking: 'asking…', trying: 'trying it now', solved: 'solved', open: 'not solved', failed: 'no answer came' }
const cost = (c: Rescue['cost']) => (!c.tokens ? '' : c.local ? `${formatCount(c.tokens)} tokens, no cloud cost` : c.usd === null ? `${formatCount(c.tokens)} tokens, cost unknown` : `≈ ${formatCost(c.usd)}`)

/** Rescue mode in the task screen: the state, and for each rescue why, the report, the answer, the message and the cost. */
export function RescuePanel({ task, panel, running }: { task: Task; panel: Panel; running: boolean }) {
  const { limit, list } = panel.rescues, used = list.filter((r) => r.state !== 'failed').length, { busy, error, run } = useAction()
  const [back, setBack] = useState<Rescue | null>(null)
  if (!task.rescue && !list.length && !task.phase) return null
  return (
    <section aria-label="Rescue mode">
      <h2>Rescue mode</h2>
      {task.phase && <p className={`phase ${task.phase}`}>{PHASE[task.phase]}</p>}
      {task.rescue && <p className="hint">{task.rescue.label} is asked only when the main model is stuck. {used} of {limit} rescues used.</p>}
      {running && task.rescue && !task.decision && <button type="button" disabled={busy || task.pausing || used >= limit || !['working', 'trying', 'solved'].includes(task.phase ?? '')} onClick={() => void run(() => call('brain.askNow', task.id))}>Ask reviewer now</button>}
      {running && task.pausing && <p className="hint" role="status">Zorqel waits until the running step has ended. Then it goes on.</p>}
      <ErrorText text={error} />
      <ol className="findings">{list.map((r) => (
        <li key={r.id} className={r.state === 'solved' ? 'fine' : r.state === 'open' || r.state === 'failed' ? 'warning' : ''}><strong>{STATE[r.state][0]!.toUpperCase()}{STATE[r.state].slice(1)}</strong><p>{r.why}</p><p className="hint">{[r.model, cost(r.cost)].filter(Boolean).join(' · ')}</p>
          {r.restored && r.restored.files.length > 0 && <p className="hint">Zorqel restored a better version of {r.restored.files.join(', ')}.{r.restored.taken ? ' You took that back.' : ''}{!running && !r.restored.taken && task.review === 'open' && <> <button type="button" onClick={() => setBack(r)}>Take back</button></>}</p>}
          {r.report && <Text title="Report" text={r.report} />}
          {r.answer && <details><summary className="hint">Answer</summary><p><strong>Cause:</strong> {r.answer.cause}</p><p><strong>Approach:</strong> {r.answer.approach}</p><p><strong>First step:</strong> {r.answer.firstStep}</p><p><strong>Check:</strong> {r.answer.check}</p></details>}
          {r.message && <Text title="Message to the main model" text={r.message} />}
        </li>
      ))}</ol>
      {back && <Confirm title="Take back the restore" action="Take back" text={`Put ${back.restored!.files.join(', ')} back as before Zorqel restored the better version? Files that changed after that are left alone.`} onClose={() => setBack(null)} onYes={() => void run(async () => { const { id } = back; setBack(null); await call('brain.takeBack', { taskId: task.id, rescueId: id }); await call('brain.refreshPanel', task.id) })} />}
    </section>
  )
}

function Text({ title, text }: { title: string; text: string }) {
  const [open, setOpen] = useState(false)
  return <><button type="button" className="ghost link" onClick={() => setOpen(true)}>{title}</button>{open && <Dialog title={title} wide onClose={() => setOpen(false)}><pre className="report" tabIndex={0}>{text}</pre><footer><button type="button" onClick={() => void copy(text)}>Copy</button><button type="button" className="primary" onClick={() => setOpen(false)}>Done</button></footer></Dialog>}</>
}

const RESULT: Record<FinalClaim['result'], string> = { waiting: 'waits for you', dropped: 'not used', skipped: 'skipped by you', passed: 'the test passes, so the claim was wrong', failed: 'the test fails. Sent to the main model', broken: 'the test could not run properly, so it was not used' }
export function FinalPanel({ final: f }: { final: FinalCheck }) {
  return (
    <section aria-label="Final check"><h2>Final check</h2><p className="hint">{f.note || `${f.model} looked for requirements that still fail.`}</p>
      <ol className="findings">{f.claims.map((c, i) => <li key={i} className={c.result === 'failed' ? 'warning' : ''}><strong>{c.requirement}</strong><p>{c.claim}</p><p className="hint">{RESULT[c.result]}{c.result === 'dropped' && `. ${c.output}`}</p>{c.result !== 'dropped' && <Text title="Test" text={`${c.file}\n\n${c.code}\n\nCommand: ${c.command}${c.output ? `\n\nOutput:\n${c.output}` : ''}`} />}</li>)}</ol>
    </section>
  )
}

const BY = { alone: 'done alone', rescue: 'done after a rescue', handover: 'done by' }
export function Parts({ parts }: { parts: TaskPart[] }) {
  return (
    <section aria-label="Steps"><h2>Steps</h2><ol className="plan">{parts.map((p, i) => <li key={i} className={p.status}><details><summary><span className="sr">{p.status === 'done' ? 'Done: ' : p.status === 'doing' ? 'Now: ' : 'Next: '}</span>{p.title}<span className="hint">{p.status === 'done' && p.by ? ` ${BY[p.by]}${p.by === 'handover' ? ` ${p.model}` : ''}` : p.status === 'doing' ? `${p.model ? ` with ${p.model}` : ''}${p.attempts ? ` ${p.attempts} failed ${p.attempts === 1 ? 'try' : 'tries'}` : ''}` : ''}</span></summary><p className="hint">{p.goal}</p><p className="mono">{p.test}</p></details></li>)}</ol></section>
  )
}

/** A question that holds the task. */
export function DecisionCard({ task, decision: q, models, connections }: { task: Task; decision: Decision; models: Model[]; connections: Connection[] }) {
  const [model, setModel] = useState('')
  const [note, setNote] = useState('')
  const [answers, setAnswers] = useState<string[]>(() => (q.questions ?? []).map((x) => (x.recommended === null ? '' : x.options[x.recommended]!.label)))
  const [consents, setConsents] = useState<StartCheck['consents']>([])
  const { busy, error, run } = useAction()
  const needsModel = q.choices.some((c) => c.model)
  const pick = (ref: string) => { setModel(ref); setConsents([]); if (ref && task.modelRef) void run(async () => setConsents((await call('brain.check', { projectId: task.projectId, modelRef: task.modelRef!, rescueRef: ref })).consents)) }
  const choose = (id: string, withModel: boolean) => void run(async () => {
    if (withModel) for (const c of consents) await call('brain.consent', { projectId: task.projectId, connectionId: c.connectionId })
    await call('brain.decide', { taskId: task.id, id: q.id, choice: id, ...(withModel ? { modelRef: model } : {}), ...(note.trim() ? { note: note.trim() } : {}), ...(q.questions && id === 'answer' ? { answers } : {}) })
  })
  return (
    <section className="approval decision" aria-label="Your decision">
      <h2>{q.title}</h2>{q.text && <p className="pre">{q.text}</p>}
      {q.questions?.map((x, i) => <Choice key={i} question={x} value={answers[i] ?? ''} onChange={(v) => setAnswers(answers.map((a, n) => (n === i ? v : a)))} />)}
      {q.warnings?.map((w) => <p key={w} className="warn">{w}</p>)}
      {q.code && <pre className="input" tabIndex={0}>{q.code}</pre>}
      {needsModel && <label className="row nowrap">Model<ModelOptions label="Model for this" models={models.filter((m) => m.id !== task.modelRef)} connections={connections} value={model} onChange={pick} empty="Choose a model" /></label>}
      {consents.map((c) => <p key={c.connectionId} className="warn">This sends your messages and code from this project to {c.name} at {c.host}. You are asked once for this project.</p>)}
      <ErrorText text={error} />
      {['stuck', 'still_stuck'].includes(q.kind) && <input aria-label="A hint for the model" placeholder="A hint for the model (optional)" value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} />}
      <div className="row">{q.choices.map((c) => <button key={c.id} type="button" className={c.primary ? 'primary' : c.id === 'stop' ? 'danger' : ''} disabled={busy || (c.model && !model) || (c.id === 'answer' && answers.some((a) => !a.trim()))} onClick={() => choose(c.id, !!c.model)}>{c.model && consents.length ? `Agree and ${c.label[0]!.toLowerCase()}${c.label.slice(1)}` : c.label}</button>)}</div>
    </section>
  )
}

/** One open choice: the alternatives with what speaks for them, or the user's own words. */
function Choice({ question: q, value, onChange }: { question: Question; value: string; onChange: (v: string) => void }) {
  const own = !q.options.some((o) => o.label === value)
  const [writing, setWriting] = useState(false)
  const name = q.question
  return (
    <fieldset className="choice"><legend>{q.question}</legend>
      {q.options.map((o, i) => <label key={i} className="check"><input type="radio" name={name} checked={!writing && value === o.label} onChange={() => { setWriting(false); onChange(o.label) }} /><span><strong>{o.label}</strong>{i === q.recommended && <span className="tag allowed">Recommended by the model</span>}{o.why && <span className="hint">{o.why}</span>}</span></label>)}
      <label className="check"><input type="radio" name={name} checked={writing} onChange={() => { setWriting(true); onChange('') }} /><span><strong>Something else</strong></span></label>
      {writing && <input autoFocus aria-label={`Your answer to: ${q.question}`} placeholder="Your own answer" maxLength={2000} value={own ? value : ''} onChange={(e) => onChange(e.target.value)} />}
    </fieldset>
  )
}

/** Which model helps when the main model is stuck, and whether a planner splits the task first. */
export function HelpPicker({ rescue, onRescue, planner, onPlanner, models, connections, disabled, follow }: { rescue: string | null; onRescue: (ref: string | null) => void; planner: string | null; onPlanner: (ref: string | null) => void; models: Model[]; connections: Connection[]; disabled: boolean; /** The task exists already, so step mode cannot start any more. */ follow: boolean }) {
  const [open, setOpen] = useState(false)
  const name = models.find((m) => m.id === rescue)?.name
  return (
    <>
      <button type="button" className="ghost" disabled={disabled} onClick={() => setOpen(true)}>{name ? `Rescue: ${name}` : 'Add rescue model'}{planner ? ' · steps' : ''}</button>
      {open && <Dialog title="Help for the main model" onClose={() => setOpen(false)}>
        <label>Rescue model<ModelOptions label="Rescue model" models={models} connections={connections} value={rescue ?? ''} onChange={(v) => onRescue(v || null)} empty="None" /></label>
        <p className="hint">The main model works alone. Only when Zorqel's records show that it is stuck, this model gets one short report and gives one piece of advice. It cannot read or change files. When to ask, and how often, is in Settings under Brain.</p>
        {!follow && <>
          <label className="check"><input type="checkbox" checked={!!planner} onChange={(e) => onPlanner(e.target.checked ? rescue ?? models[0]?.id ?? null : null)} /><span><strong>Step mode</strong></span></label>
          <p className="hint">For hard tasks. A planner splits the task into small steps with a test each. The main model does one at a time with an empty memory, and goes on only when the test passes.</p>
          {planner && <label>Planner<ModelOptions label="Planner" models={models} connections={connections} value={planner} onChange={(v) => { if (v) onPlanner(v) }} empty="Choose a model" /></label>}
        </>}
        <footer><button type="button" className="primary" onClick={() => setOpen(false)}>Done</button></footer>
      </Dialog>}
    </>
  )
}
