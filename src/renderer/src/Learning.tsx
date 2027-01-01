import { useCallback, useEffect, useState } from 'react'
import type { BrainProject, NoteCategory, NoteTags, Period, Progress, ProjectNote, ResetPreview, Source, TaskType, Totals } from '../../shared/types'
import { call, formatCost, formatCount } from './api'
import { Confirm, Dialog, ErrorText, useAction } from './ui'

export const TYPES: Record<TaskType, string> = { fix: 'Fixing a problem', feature: 'New feature', refactor: 'Reorganising code', tests: 'Writing tests', docs: 'Documentation', other: 'Other' }
export const CATEGORIES: Record<NoteCategory, string> = { tests: 'Tests', build: 'Build and setup', ui: 'User interface', database: 'Database', network: 'Network and APIs', files: 'Files', logic: 'Program logic', other: 'Other' }
const ROLE: Record<string, string> = { main: 'main model', rescue: 'gave advice', final: 'did the final check', reviewer: 'reviewer', helper: 'helper', note: 'wrote the note', design: 'reviewed the design', planner: 'planned the steps', handover: 'took over a step' }
const day = (at: number) => new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })

/** One line per model, with everything it did. */
function Sources({ list }: { list: Source[] }) {
  const models = new Map<string, Source[]>()
  for (const s of list) { const key = s.modelRef; models.set(key, [...(models.get(key) ?? []), s]) }
  return <ul>{[...models].map(([key, s]) => <li key={key}>{s[0]!.model} at {s[0]!.host}{s[0]!.local ? ' (local)' : ''}: {[...new Set(s.map((x) => ROLE[x.role] ?? x.role))].join(', ')}</li>)}</ul>
}

const OUTCOME = { helped: 'passed', failed: 'failed', unknown: 'not verified' }
const FROM: Record<ProjectNote['origin'], string> = { user: 'Written by you', import: 'Imported', task: 'From a verified fix', rescue: 'After a rescue', review: 'From a design review', handover: 'From a hand over' }
/** The model that wrote it, or the main model of its task. */
const writer = (n: ProjectNote) => (n.sources.find((s) => s.role === 'note') ?? n.sources.find((s) => s.role === 'main') ?? n.sources[0])?.model
const tagText = (t: NoteTags) => [...t.languages, ...t.frameworks, ...t.systems].join(', ')

/** The notes of one project, or the general lessons when there is no project. */
export function NotesDialog({ project, projects, onClose }: { project: BrainProject | null; projects: BrainProject[]; onClose: () => void }) {
  const [notes, setNotes] = useState<ProjectNote[] | null>(null)
  const [editing, setEditing] = useState<ProjectNote | 'new' | null>(null)
  const [removing, setRemoving] = useState<ProjectNote | null>(null)
  const [moving, setMoving] = useState<ProjectNote | null>(null)
  const [kind, setKind] = useState<NoteCategory | ''>('')
  const [told, setTold] = useState<string[]>([])
  const kinds = (Object.keys(CATEGORIES) as NoteCategory[]).filter((c) => notes?.some((n) => n.category === c)), projectId = project?.id ?? null
  const { busy, error, run } = useAction()
  const load = useCallback(async () => setNotes(await call('brain.notes', projectId)), [projectId])
  useEffect(() => { void load() }, [load])
  if (editing) return <NoteForm projectId={projectId} note={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { await load(); setEditing(null) }} />
  if (removing) return <Confirm title="Delete note" text={`Delete the note "${removing.situation}"? This cannot be undone.`} action="Delete" onClose={() => setRemoving(null)} onYes={() => void run(async () => { await call('brain.removeNote', removing.id); await load() })} />
  if (moving) return <MoveDialog note={moving} projects={projects} onClose={() => setMoving(null)} onMoved={async () => { await load(); setMoving(null) }} />
  const save = (n: ProjectNote, enabled: boolean) => void run(async () => { await call('brain.saveNote', { id: n.id, projectId: n.projectId, situation: n.situation, wrong: n.wrong, worked: n.worked, category: n.category, enabled }); await load() })
  return (
    <Dialog title={project ? `Notes for ${project.name}` : 'General lessons'} wide onClose={onClose}>
      <p>{project ? 'After a fix that tests or a build confirmed, the main model writes a short lesson. Later tasks in this project get the few that fit. The model sees how many there are of each kind and can look up more.' : 'Lessons that hold in every project. They name no project, file or code. A model only gets one after you approved it, and only when its tags and words fit the task.'} Notes stay on this device, except when a task uses a cloud model.</p>
      {notes?.length === 0 && <p className="empty">{project ? 'No notes yet.' : 'No general lessons yet.'}</p>}
      {kinds.length > 1 && <label>Show<select value={kind} onChange={(e) => setKind(e.target.value as NoteCategory | '')}><option value="">All ({notes!.length})</option>{kinds.map((c) => <option key={c} value={c}>{CATEGORIES[c]} ({notes!.filter((n) => n.category === c).length})</option>)}</select></label>}
      <ul className="notes-list">{notes?.filter((n) => !kind || n.category === kind).map((n) => (
        <li key={n.id} className={n.enabled && !n.flag && n.approved ? '' : 'off'}>
          <NoteText n={n} />
          {!n.approved && <p className="warn">Not used yet. Read it, then approve or delete it.</p>}
          {n.flag && <p className="warn">Not used now. {n.flag}</p>}
          <details className="hint"><summary>{FROM[n.origin]}, {day(n.at)}{writer(n) ? `, by ${writer(n)}` : ''}{n.edited ? ', edited by you' : ''}. Used in {n.uses} {n.uses === 1 ? 'task' : 'tasks'}{n.uses > 0 ? `: ${n.usesVerified} passed, ${n.usesFailed} failed` : ''}</summary>
            {n.evidence && <p>Evidence: {n.evidence}</p>}{n.files.length > 0 && <p>Files: <span className="mono">{n.files.join(', ')}</span></p>}
            {n.tasks.length > 0 && <ul>{n.tasks.map((t, i) => <li key={i}>{t.title}, {day(t.at)}: {OUTCOME[t.outcome]}</li>)}</ul>}<Sources list={n.sources} /></details>
          <div className="row">{!n.approved && <button type="button" className="primary" disabled={busy} onClick={() => void run(async () => { await call('brain.approveNote', n.id); await load() })}>Approve</button>}<button type="button" onClick={() => setEditing(n)}>Edit</button>{n.approved && (n.flag || !n.enabled ? <button type="button" disabled={busy} onClick={() => save(n, true)}>Use again</button> : <button type="button" disabled={busy} onClick={() => save(n, false)}>Turn off</button>)}<button type="button" onClick={() => setMoving(n)}>Move</button><button type="button" className="danger" onClick={() => setRemoving(n)}>Delete</button></div>
        </li>
      ))}</ul>
      {told.length > 0 && <div className="hint" role="status">{told.slice(0, 8).map((t) => <p key={t}>{t}</p>)}{told.length > 8 && <p>{told.length - 8} more were left out.</p>}</div>}
      <ErrorText text={error} />
      <footer><button type="button" onClick={() => setEditing('new')}>Write a note</button><button type="button" disabled={busy} onClick={() => void run(async () => { const r = await call('brain.importNotes', projectId); if (r) { setTold([`Imported ${r.added} ${r.added === 1 ? 'note' : 'notes'}.${!project && r.added ? ' They wait for your approval.' : ''}`, ...r.skipped.map((s) => `Left out ${s}`)]); await load() } })}>Import</button>
        <button type="button" disabled={busy || !notes?.length} onClick={() => void run(async () => { const f = await call('brain.exportNotes', projectId); if (f) setTold([`Saved to ${f}`]) })}>Export</button><button type="button" className="primary" onClick={onClose}>Close</button></footer>
    </Dialog>
  )
}

const NoteText = ({ n }: { n: ProjectNote }) => (
  <><strong>{n.situation}</strong><span className="hint">{CATEGORIES[n.category]}{tagText(n.tags) && ` · ${tagText(n.tags)}`}</span>
    {n.wrong && <p><span className="hint">What went wrong:</span> {n.wrong}</p>}<p><span className="hint">What worked:</span> {n.worked}</p></>
)

/** Notes from the task on screen that wait for approval. */
export function Suggestions({ notes, reload }: { notes: ProjectNote[]; reload: () => Promise<void> }) {
  const [editing, setEditing] = useState<ProjectNote | null>(null)
  const { busy, error, run } = useAction()
  const act = (work: () => Promise<unknown>) => void run(async () => { await work(); await reload() })
  return (
    <section aria-label="Suggested notes"><h2>Suggested notes</h2><p className="hint">Not used until you approve them.</p>
      <ul className="findings">{notes.map((n) => <li key={n.id}><p className="hint">{n.projectId ? 'Project note' : 'General lesson'}</p><NoteText n={n} /><div className="row small"><button type="button" className="primary" disabled={busy} onClick={() => act(() => call('brain.approveNote', n.id))}>Approve</button><button type="button" onClick={() => setEditing(n)}>Edit</button><button type="button" disabled={busy} onClick={() => act(() => call('brain.removeNote', n.id))}>Discard</button></div></li>)}</ul>
      <ErrorText text={error} />
      {editing && <NoteForm projectId={editing.projectId} note={editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await reload() }} />}
    </section>
  )
}

function MoveDialog({ note, projects, onClose, onMoved }: { note: ProjectNote; projects: BrainProject[]; onClose: () => void; onMoved: () => Promise<void> }) {
  const places = projects.filter((p) => p.id !== note.projectId)
  const [target, setTarget] = useState(note.projectId === null ? places[0]?.id ?? '' : 'general')
  const { busy, error, run } = useAction()
  return (
    <Dialog title="Move note" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await call('brain.moveNote', { id: note.id, projectId: target === 'general' ? null : target }); await onMoved() }) }}>
        <p>{note.situation}</p>
        <label>Move to<select value={target} onChange={(e) => setTarget(e.target.value)}>{note.projectId !== null && <option value="general">General lessons</option>}{places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <p className="hint">{target === 'general' ? 'Zorqel first checks that it names no project, path, code or secret. That check cannot find everything, so read it too.' : 'Its list of files is removed, because it belongs to another project.'}</p>
        <ErrorText text={error} />
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !target}>Move</button></footer>
      </form>
    </Dialog>
  )
}

function NoteForm({ projectId, note, onClose, onSaved }: { projectId: string | null; note: ProjectNote | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [v, setV] = useState({ situation: note?.situation ?? '', wrong: note?.wrong ?? '', worked: note?.worked ?? '', category: note?.category ?? ('other' as NoteCategory) })
  const [tags, setTags] = useState({ languages: note?.tags.languages.join(', ') ?? '', frameworks: note?.tags.frameworks.join(', ') ?? '', systems: note?.tags.systems.join(', ') ?? '' })
  const { busy, error, run } = useAction()
  const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6)
  return (
    <Dialog title={note ? 'Edit note' : projectId ? 'Write a note' : 'Write a general lesson'} wide onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await call('brain.saveNote', { ...(note ? { id: note.id } : {}), projectId, ...v, tags: { languages: list(tags.languages), frameworks: list(tags.frameworks), systems: list(tags.systems) }, enabled: note?.enabled ?? true }); await onSaved() }) }}>
        {!projectId && <p className="hint">Leave out names of projects, files, folders and code.</p>}
        <label>Situation<textarea data-focus rows={2} maxLength={1000} value={v.situation} onChange={(e) => setV({ ...v, situation: e.target.value })} /></label>
        <label>What went wrong (optional)<textarea rows={2} maxLength={1000} value={v.wrong} onChange={(e) => setV({ ...v, wrong: e.target.value })} /></label>
        <label>What works<textarea rows={2} maxLength={1000} value={v.worked} onChange={(e) => setV({ ...v, worked: e.target.value })} /></label>
        <label>Kind of problem<select value={v.category} onChange={(e) => setV({ ...v, category: e.target.value as NoteCategory })}>{Object.entries(CATEGORIES).map(([k, name]) => <option key={k} value={k}>{name}</option>)}</select></label>
        <div className="grid">{([['languages', 'Languages', 'typescript'], ['frameworks', 'Frameworks', 'react'], ['systems', 'Operating systems', 'windows']] as const).map(([k, label, example]) => <label key={k}>{label}<input value={tags[k]} placeholder={`Any, or ${example}`} onChange={(e) => setTags({ ...tags, [k]: e.target.value })} /></label>)}</div>
        <ErrorText text={error} />
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !v.situation.trim() || !v.worked.trim()}>Save</button></footer>
      </form>
    </Dialog>
  )
}

const month = (key: string) => new Date(`${key}-15T12:00:00`).toLocaleDateString([], { month: 'long', year: 'numeric' })
const rate = (part: number, all: number) => (all ? `${Math.round((part / all) * 100)}%` : 'None yet')
const cost = (t: Totals) => `${formatCost(t.usd)}${t.unpricedTokens ? ` + ${formatCount(t.unpricedTokens)} tokens without a price` : ''}`

export function ProgressView() {
  const [type, setType] = useState<TaskType | null>(null)
  const [data, setData] = useState<Progress | null>(null)
  const [shown, setShown] = useState<Period>('all')
  const [resetting, setResetting] = useState<ResetPreview | null>(null)
  const { error, run } = useAction()
  const load = useCallback(() => run(async () => setData(await call('brain.progress', { type }))), [type])
  useEffect(() => { void load() }, [load])
  const t = data?.[shown]
  return (
    <main className="settings">
      {resetting && <ResetDialog preview={resetting} onClose={() => setResetting(null)} onDone={async () => { setResetting(null); await load() }} />}
      <header className="top"><h1>Progress</h1></header>
      <div className="panel">
        <div className="intro"><p>Only what was measured. A task counts as verified when a test or build passed with the final code.</p>
          <label>Kind of task<select value={type ?? ''} onChange={(e) => setType((e.target.value || null) as TaskType | null)}><option value="">All</option>{Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label></div>
        <div className="row"><div className="areas periods" role="group" aria-label="Period">{(Object.keys(PERIODS) as Period[]).map((p) => <button key={p} type="button" aria-pressed={shown === p} onClick={() => setShown(p)}>{PERIODS[p]}</button>)}</div><span className="grow" />
          <button type="button" onClick={() => void run(async () => setResetting(await call('brain.resetPreview', shown)))}>Reset {PERIODS[shown].toLowerCase()}</button></div>
        <ErrorText text={error} />
        {t && <>
          <dl className="figures">
            <div><dt>Done alone</dt><dd>{rate(t.alone, t.tasks)}</dd><p className="hint">{t.alone} of {t.tasks} tasks were verified without help from another model</p></div>
            <div><dt>Verified</dt><dd>{rate(t.verified, t.tasks)}</dd><p className="hint">{t.verified} of {t.tasks} tasks</p></div>
            <div><dt>Rescues</dt><dd>{t.rescues}</dd><p className="hint">{t.rescued} of them solved the problem, in {t.tasks} tasks</p></div>
            <div><dt>Loops caught</dt><dd>{t.loops}</dd><p className="hint">{t.troubles} signs of trouble in all</p></div>
            <div><dt>Cloud cost</dt><dd>≈ {formatCost(t.usd)}</dd><p className="hint">{t.unpricedTokens ? `plus ${formatCount(t.unpricedTokens)} tokens without a known price` : 'estimated from known prices'}</p></div>
            {t.stepsAlone + t.stepsHelped + t.stepsHanded > 0 && <div><dt>Steps finished</dt><dd>{t.stepsAlone + t.stepsHelped + t.stepsHanded}</dd><p className="hint">{t.stepsAlone} alone, {t.stepsHelped} after a rescue, {t.stepsHanded} by hand over</p></div>}
          </dl>
          {t.tasks > 0 && t.tasks < 20 && <p className="hint">With only {t.tasks} {t.tasks === 1 ? 'task' : 'tasks'}, these percentages can change a lot by chance.</p>}
          {shown === 'all' && data.months.length > 0 && <div className="table card"><table aria-label="By month"><thead><tr><th>Month</th><th>Tasks</th><th>Done alone</th><th>Verified</th><th>Rescues (solved)</th><th>Loops</th><th>Cloud cost</th></tr></thead>
            <tbody>{data.months.map((m) => <tr key={m.month}><td>{month(m.month)}</td><td>{m.tasks}</td><td>{rate(m.alone, m.tasks)} ({m.alone})</td><td>{rate(m.verified, m.tasks)} ({m.verified})</td><td>{m.rescues} ({m.rescued})</td><td>{m.loops}</td><td>≈ {cost(m)}</td></tr>)}</tbody></table></div>}
          <details className="hint"><summary>How this is counted</summary><ul className="notes">
            <li>Every task you started counts, also stopped and failed ones, and questions that cannot be verified.</li>
            <li>"Done alone" means: verified, with a local main model, and no advice, step plan or hand over from another model reached it. Notes may have helped.</li>
            <li>In step mode, a step counts when its test passed. "After a rescue" means that advice from another model reached the main model during the step.</li>
            <li>Days follow this device's clock, and weeks start on Monday. A task belongs to the day it was started.</li>
            <li>A result you undid does not count as verified. Deleted tasks still count.</li></ul></details>
        </>}
      </div>
    </main>
  )
}

const PERIODS: Record<Period, string> = { today: 'Today', week: 'This week', all: 'All time' }

function ResetDialog({ preview: p, onClose, onDone }: { preview: ResetPreview; onClose: () => void; onDone: () => Promise<void> }) {
  const [saved, setSaved] = useState<string | null>(null)
  const { busy, error, run } = useAction()
  const t = p.totals, steps = t.stepsAlone + t.stepsHelped + t.stepsHanded
  return (
    <Dialog title={`Reset ${PERIODS[p.period].toLowerCase()}?`} onClose={onClose}>
      {!t.tasks ? <p>There are no results in this period.</p> : <>
        <p>This removes the results of <strong>{t.tasks} {t.tasks === 1 ? 'task' : 'tasks'}</strong>, started {day(p.first!) === day(p.last!) ? `on ${day(p.first!)}` : `from ${day(p.first!)} to ${day(p.last!)}`}:</p>
        <ul className="notes"><li>{t.verified} verified, {t.alone} of them done alone</li><li>{t.rescues} rescues, {t.loops} loops, {t.troubles} signs of trouble</li>{steps > 0 && <li>{steps} {steps === 1 ? 'step' : 'steps'} from step mode</li>}<li>Cloud cost ≈ {cost(t)}, as shown on this page</li></ul>
        <p>{p.period === 'all' ? 'All numbers on this page start again at zero.' : `They also disappear from the longer totals${p.period === 'today' ? ', so from this week, this month and all time' : ', so from the months and all time'}.`} This cannot be undone.</p>
        <p className="hint">Chats, projects, tasks and notes stay. Spending limits stay too, and still count what was spent today.</p></>}
      {saved && <p className="hint" role="status">Saved to {saved}</p>}
      <ErrorText text={error} />
      <footer>{t.tasks > 0 && <button type="button" disabled={busy} onClick={() => void run(async () => setSaved(await call('brain.exportProgress', p.period)))}>Export first</button>}<button type="button" data-focus onClick={onClose}>Cancel</button>{t.tasks > 0 && <button type="button" className="danger" disabled={busy} onClick={() => void run(async () => { await call('brain.resetProgress', p.period); await onDone() })}>Reset</button>}</footer>
    </Dialog>
  )
}
