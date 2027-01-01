import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { agentContext } from '../../shared/setup'
import type { AppEvent, BrainProject, ChangedFile, Connection, FileDiff, McpServer, Model, Panel, Rules, SandboxStatus, Settings, Speed, StartCheck, Step, Task, TaskType, ToolStep, TroubleRule, UndoResult } from '../../shared/types'
import { call, formatContext, formatCost, formatCount, formatSize, formatTime } from './api'
import { Act, Said } from './Actions'
import { AttachButton, AttachedFiles, useAttachments } from './Attach'
import { Picture } from './Chat'
import { NotesDialog, Suggestions, TYPES } from './Learning'
import { Markdown } from './markdown'
import { DecisionCard, FinalPanel, HelpPicker, Parts, PHASE, RescuePanel } from './Rescue'
import { ModelOptions, pickable } from './Settings'
import { SetupGuard } from './Setup'
import { Pictures, TryoutPanel } from './Tryout'
import { formatSpeed, Live, ToolMenu } from './Tools'
import { Confirm, Dialog, ErrorText, Icon, Mark, useAction } from './ui'
import { insertAt, VoiceButton } from './Voice'

const rules = (p: Rules) => p.edits === 'always' ? (p.shell === 'always' ? 'It may change files and run commands' : 'It may change files, and asks before commands') : p.shell === 'always' ? 'It may run commands, and asks before changes' : 'It asks before every change and command'
const STATE: Record<Task['state'], string> = { running: 'Working', waiting: 'Needs your approval', done: 'Finished', stopped: 'Stopped', failed: 'Failed' }
/** A question about how to go on is not a permission. */
const stateOf = (t: Task) => (t.decision ? 'Needs your decision' : STATE[t.state])
const REVIEW: Record<Task['review'], string> = { none: '', open: 'changes to review', accepted: 'accepted', undone: 'undone' }
const active = (t: Task | null) => t?.state === 'running' || t?.state === 'waiting'

export type BrainState = ReturnType<typeof useBrain>

/** Lives in the app frame, so a task keeps reporting while another screen is open. */
export function useBrain(notify: (text: string) => void) {
  const [projects, setProjects] = useState<BrainProject[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [steps, setSteps] = useState<Step[]>([])
  const [panel, setPanel] = useState<Panel | null>(null)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [session, setSession] = useState(0)
  const current = useRef<string | null>(null)

  const reload = useCallback(async () => { setProjects(await call('brain.projects')); setTasks(await call('brain.tasks')) }, [])
  const show = useCallback((id: string | null) => {
    current.current = id
    setTaskId(id); setSteps([]); setPanel(null)
    if (id) void call('brain.panel', id).then((p) => { if (current.current === id) setPanel(p) }, () => {})
    if (id) void call('brain.steps', id).then((list) => { if (current.current === id) setSteps(list) }, (e: Error) => notify(e.message))
  }, [notify])
  const open = useCallback((id: string | null, projectId?: string) => { if (projectId) setChosen(projectId); setSession((n) => n + 1); show(id) }, [show])
  const stop = useCallback(() => { if (current.current) void call('brain.stop', current.current) }, [])

  useEffect(() => { void reload().catch((e: Error) => notify(e.message)) }, [reload, notify])
  useEffect(() => {
    let pending: Extract<AppEvent, { type: 'step_delta' }>[] = [], frame = 0
    const flush = () => {
      frame = 0
      const batch = pending
      pending = []
      setSteps((list) => list.map((s) => {
        const pieces = batch.filter((d) => d.stepId === s.id)
        if (!pieces.length || (s.kind !== 'text' && s.kind !== 'reasoning')) return s
        let { text } = s
        for (const d of pieces) if (text.length >= d.at) text = text.slice(0, d.at) + d.text
        return { ...s, text }
      }))
    }
    const off = window.zorqel.onEvent((e) => {
      if (e.type === 'projects') void call('brain.projects').then(setProjects, () => {})
      else if (e.type === 'task') setTasks((list) => [e.task, ...list.filter((t) => t.id !== e.task.id)].sort((a, b) => b.updatedAt - a.updatedAt))
      else if (e.type === 'panel') { if (e.panel.taskId === current.current) setPanel(e.panel) }
      else if (e.type === 'step' && e.taskId === current.current) setSteps((list) => (list.some((s) => s.id === e.step.id) ? list.map((s) => (s.id === e.step.id ? e.step : s)) : [...list, e.step]))
      else if (e.type === 'step_delta' && e.taskId === current.current) { pending.push(e); frame ||= requestAnimationFrame(flush) }
    })
    return () => { off(); cancelAnimationFrame(frame) }
  }, [])

  const task = tasks.find((t) => t.id === taskId) ?? null
  const project = projects.find((p) => p.id === (task?.projectId ?? chosen ?? tasks[0]?.projectId)) ?? projects[0] ?? null
  return { projects, tasks, steps, panel: panel?.taskId === taskId ? panel : null, task, project, projectId: project?.id ?? null, session, open, show, stop, reload, waiting: tasks.some((t) => t.state === 'waiting') }
}

export function BrainList({ brain, active: shown, onOpen, onProgress, progress }: { brain: BrainState; active: boolean; onOpen: () => void; onProgress: () => void; progress: boolean }) {
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<BrainProject | null>(null)
  const [notes, setNotes] = useState<BrainProject | 'general' | null>(null)
  return (
    <>
      <button type="button" className="new" disabled={!brain.projects.length} onClick={() => { brain.open(null); onOpen() }}><Icon name="plus" /> New task</button>
      <div className="lists">
        <section>
          <h2>Project folders <button type="button" className="ghost" aria-label="Add a project folder" onClick={() => setAdding(true)}><Icon name="plus" /></button></h2>
          {!brain.projects.length && <p className="empty">Add a folder to start.</p>}
          {brain.projects.map((p) => (
            <details key={p.id} open={brain.projectId === p.id || undefined}>
              <summary title={p.folder}><Icon name="folder" /><span>{p.name}</span>{p.localOnly && <Icon name="lock" />}</summary>
              <ul>{brain.tasks.filter((t) => t.projectId === p.id).map((t) => (
                <li key={t.id}><button type="button" className="chat-item" aria-current={shown && t.id === brain.task?.id ? 'page' : undefined} onClick={() => { brain.open(t.id, p.id); onOpen() }}>
                  <span className="title">{t.title}</span><span className={`snippet ${t.state}`}>{stateOf(t)}{REVIEW[t.review] && !active(t) ? `, ${REVIEW[t.review]}` : ''}</span>
                </button></li>
              ))}</ul>
              <div className="row small"><button type="button" className="ghost" onClick={() => { brain.open(null, p.id); onOpen() }}>New task here</button><button type="button" className="ghost" onClick={() => void call('brain.projects').then((list) => setEditing(list.find((x) => x.id === p.id) ?? p))}>Project settings</button><button type="button" className="ghost" onClick={() => setNotes(p)}>Notes</button></div>
            </details>
          ))}
        </section>
      </div>
      <button type="button" className="ghost settings-link" onClick={() => setNotes('general')}><Icon name="file" /> General lessons</button>
      <button type="button" className="ghost settings-link" aria-current={progress ? 'page' : undefined} onClick={onProgress}><Icon name="chart" /> Progress</button>
      {notes && <NotesDialog project={notes === 'general' ? null : notes} projects={brain.projects} onClose={() => setNotes(null)} />}
      {adding && <AddProject onClose={() => setAdding(false)} onAdded={async (p) => { await brain.reload(); brain.open(null, p.id); onOpen() }} />}
      {editing && <ProjectSettings project={editing} onClose={() => setEditing(null)} reload={async (removed) => { if (removed && brain.projectId === editing.id) brain.open(null); await brain.reload() }} />}
    </>
  )
}

function AddProject({ onClose, onAdded }: { onClose: () => void; onAdded: (p: BrainProject) => Promise<void> }) {
  const [folder, setFolder] = useState('')
  const [localOnly, setLocalOnly] = useState(false)
  const { busy, error, run } = useAction()
  return (
    <Dialog title="Add a project folder" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await onAdded(await call('brain.addProject', { folder: folder.trim(), localOnly })); onClose() }) }}>
        <label>Folder<span className="row nowrap"><input value={folder} placeholder="C:\Projects\my-app" onChange={(e) => setFolder(e.target.value)} /><button type="button" onClick={() => void run(async () => { const f = await call('brain.pickFolder'); if (f) setFolder(f) })}>Browse</button></span></label>
        <label className="check"><input type="checkbox" checked={localOnly} onChange={(e) => setLocalOnly(e.target.checked)} />Local only: never send anything from this project to a cloud model</label>
        <p className="hint">Only add folders you trust. Commands such as tests run the project's own code. It runs in Zorqel's sandbox, which reaches only this folder. That protects you well, but not perfectly.</p>
        <ErrorText text={error} />
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !folder.trim()}>Add folder</button></footer>
      </form>
    </Dialog>
  )
}

function ProjectSettings({ project, onClose, reload }: { project: BrainProject; onClose: () => void; reload: (removed: boolean) => Promise<void> }) {
  const [p, setP] = useState(project)
  const [command, setCommand] = useState('')
  const [removing, setRemoving] = useState(false)
  const { busy, error, run } = useAction()
  const add = () => { const c = command.trim(); if (c && !p.commands.includes(c)) setP({ ...p, commands: [...p.commands, c] }); setCommand('') }
  if (removing) return <Confirm title="Remove project" text={`Remove "${project.name}" and its tasks from Zorqel? The files in the folder stay as they are now, and you can no longer undo changes in it.`} action="Remove" onClose={onClose} onYes={() => void run(async () => { await call('brain.removeProject', project.id); await reload(true) })} />
  return (
    <Dialog title="Project settings" wide onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await call('brain.updateProject', { id: p.id, name: p.name, edits: p.edits, shell: p.shell, packages: p.packages, localOnly: p.localOnly, online: p.online, commands: p.commands, sites: p.sites }); await reload(false); onClose() }) }}>
        <label>Name<input value={p.name} maxLength={200} onChange={(e) => setP({ ...p, name: e.target.value })} /></label>
        <p className="hint mono">{p.folder}</p>
        <div className="grid">{(['edits', 'shell', 'packages'] as const).map((k) => <label key={k}>{{ edits: 'Change files', shell: 'Run commands', packages: 'Install packages' }[k]}<select value={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.value as Rules['edits'] })}><option value="ask">Ask</option><option value="always">Always allow</option></select></label>)}</div>
        <p className="hint">"Always allow" also covers steps that delete files in this project. Undo brings back most of them, but not large files and folders such as node_modules. Commands run in the sandbox and cannot reach the rest of your device. Zorqel still asks when a step may read passwords or keys. A harmful package could send files of the project away while it is installed.</p>
        {p.shell === 'ask' && <fieldset><legend>Commands that may run without asking</legend>
          {p.commands.length ? <ul className="commands">{p.commands.map((c) => <li key={c}><code>{c}</code><button type="button" className="ghost" aria-label={`Remove ${c}`} onClick={() => setP({ ...p, commands: p.commands.filter((x) => x !== c) })}><Icon name="close" /></button></li>)}</ul> : <p className="hint">None yet. Only an exact match runs without asking.</p>}
          <span className="row nowrap"><input aria-label="Command to add" className="mono" value={command} placeholder="npm test" onChange={(e) => setCommand(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} /><button type="button" disabled={!command.trim()} onClick={add}>Add</button></span>
        </fieldset>}
        {p.sites.length > 0 && <fieldset><legend>Web sites that are always allowed</legend><ul className="commands">{p.sites.map((h) => <li key={h}><code>{h}</code><button type="button" className="ghost" aria-label={`Remove ${h}`} onClick={() => setP({ ...p, sites: p.sites.filter((x) => x !== h) })}><Icon name="close" /></button></li>)}</ul></fieldset>}
        <label className="check"><input type="checkbox" checked={p.online} onChange={(e) => setP({ ...p, online: e.target.checked })} />Online: commands, tests and programs in the sandbox may use the internet</label>
        {p.online && <p className="warn">A harmful package or program could send files of this project away, also .env files, or a picture of your screen. Your home network, your other files and the keys in Zorqel stay closed.</p>}
        <label className="check"><input type="checkbox" checked={p.localOnly} onChange={(e) => setP({ ...p, localOnly: e.target.checked })} />Local only: never send anything from this project to a cloud model</label>
        <ErrorText text={error} />
        <footer><button type="button" className="danger" onClick={() => setRemoving(true)}>Remove project</button><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !p.name.trim()}>Save</button></footer>
      </form>
    </Dialog>
  )
}

export function BrainView({ brain, connections, models, servers, speeds, settings, onOpenSettings }: { brain: BrainState; connections: Connection[]; models: Model[]; servers: McpServer[]; speeds: Record<string, Speed | null>; settings: Settings; onOpenSettings: (tab?: 'Connections' | 'Tools') => void }) {
  const { task, project, steps, panel } = brain
  const valid = (id: string | null | undefined) => (id && models.some((m) => m.id === id) ? id : null)
  const [picked, setPicked] = useState<string | null>(null)
  const modelRef = valid(picked) ?? valid(task?.modelRef) ?? valid(brain.tasks.find((t) => valid(t.modelRef))?.modelRef) ?? valid(settings.defaultModel) ?? pickable(models, null)[0]?.id ?? models[0]?.id ?? null
  const [text, setText] = useState('')
  const [rescue, setRescue] = useState<string | null>(() => (task ? task.rescue?.ref : project?.rescue) ?? null)
  const [planner, setPlanner] = useState<string | null>(null)
  const plannerRef = !task ? valid(planner) : null
  const rescueRef = rescue !== modelRef ? valid(rescue) : null
  const [consents, setConsents] = useState<StartCheck['consents']>([])
  const [check, setCheck] = useState<{ warnings: string[]; error: string | null }>({ warnings: [], error: null })
  const [deleting, setDeleting] = useState(false)
  const [sandbox, setSandbox] = useState<SandboxStatus>({ state: 'unknown', reason: '' })
  useEffect(() => { void call('sandbox.status').then(setSandbox, () => {}); return window.zorqel.onEvent((e) => { if (e.type === 'sandbox') setSandbox(e.status) }) }, [])
  const { busy, error, run, setError } = useAction()
  const seer = models.find((m) => m.id === modelRef), attached = useAttachments(async (work) => { await run(work) }, (f) => (f.kind === 'image' && seer && seer.images !== 'yes' && !settings.brain.eyes ? `${seer.name} is not known to read images. Choose another model, or one for pictures in Settings under Brain.` : null), !project || active(task)), { files } = attached, attachmentIds = files.map((f) => f.id)
  const box = useRef<HTMLTextAreaElement>(null), scroll = useRef<HTMLDivElement>(null), follow = useRef(true)
  const running = active(task)
  const other = brain.tasks.find((t) => active(t) && t.id !== task?.id)

  useLayoutEffect(() => { const s = scroll.current; if (s && follow.current) s.scrollTop = s.scrollHeight }, [steps, task])
  useLayoutEffect(() => { const b = box.current; if (b) { b.style.height = 'auto'; b.style.height = `${Math.min(b.scrollHeight, 260)}px` } }, [text])
  useEffect(() => { box.current?.focus() }, [])
  useEffect(() => { if (modelRef) void call('models.context', modelRef).catch(() => {}) }, [modelRef])
  useEffect(() => {
    if (!project || !modelRef) return
    let old = false
    void call('brain.check', { projectId: project.id, modelRef, rescueRef, ...(plannerRef ? { plannerRef } : {}) }).then((c) => { if (!old) setCheck({ warnings: c.warnings, error: null }) }, (e: Error) => { if (!old) setCheck({ warnings: [], error: e.message }) })
    return () => { old = true }
  }, [project, modelRef, models, rescueRef, plannerRef])

  const into = useCallback((change: (old: string) => string) => { setText(change); setTimeout(() => { const b = box.current; if (b) { b.focus(); b.selectionStart = b.selectionEnd = b.value.length } }) }, [])
  const quote = useCallback((t: string) => into((old) => (old.trim() ? `${old.trimEnd()}\n\n${t}` : t)), [into]), again = useCallback((t: string) => into(() => t), [into])

  const send = (agreed = false) => {
    if (!project || !modelRef || running || busy || !text.trim()) return
    void run(async () => {
      const found = await call('brain.check', { projectId: project.id, modelRef, rescueRef, ...(plannerRef ? { plannerRef } : {}) })
      if (found.consents.length && !agreed) { setConsents(found.consents); return }
      for (const c of found.consents) await call('brain.consent', { projectId: project.id, connectionId: c.connectionId })
      follow.current = true
      if (task) await call('brain.send', { taskId: task.id, modelRef, rescueRef, text, attachmentIds })
      else brain.show((await call('brain.start', { projectId: project.id, modelRef, rescueRef, text, attachmentIds, ...(plannerRef ? { plannerRef } : {}) })).id)
      setText('')
      attached.clear()
      await brain.reload()
    })
  }

  if (!project || !models.length) return (
    <main className="chat"><div className="welcome"><Mark />
      <h2>{project ? 'Connect a model first' : 'Let a model work on your code'}</h2>
      <p>{project ? 'Brain needs a model that can use tools.' : 'Add a project folder with the plus sign on the left. The model shows its plan and every change, and you can undo all of it.'}</p>
      {project && <button type="button" className="primary" onClick={() => onOpenSettings()}>Open settings</button>}
    </div></main>
  )
  const asking = steps.filter((s): s is Step & ToolStep => s.kind === 'tool' && !!s.ask)
  const u = task?.usage, model = models.find((m) => m.id === modelRef)
  return (
    <main className={`chat brain${attached.dragging ? ' dragging' : ''}`} {...attached.drop}>
      <header className="top">
        <h1>{task?.title ?? 'New task'}</h1><span className="tag" title={project.folder}>{project.name}</span>{project.localOnly && <span className="tag allowed">Local only</span>}
        <span className="hint total" title={`Tokens in the main model's last request and reply, and the most it can take.${u && u.input !== null && u.output !== null ? ` The whole task: ${formatCount(u.input)} in, ${formatCount(u.output)} out.` : ''}`}>{[formatContext(task?.context ?? null, model ? agentContext(model) : null), task?.cloud ? (u && u.cost !== null ? `≈ ${formatCost(u.cost)}` : 'cost unknown') : null].filter(Boolean).join(' · ')}</span>
        <button type="button" className="ghost" title={project.folder} onClick={() => void run(() => call('brain.openFolder', project.id))}><Icon name="folder" /> Open folder</button>
        {task && <button type="button" className="ghost" title="Save the whole task as a text file: messages, thinking, commands, reports and the log" onClick={() => void run(() => call('brain.export', task.id))}>Export</button>}
        {task && !running && <button type="button" className="ghost" aria-label="Delete task" title="Delete task" onClick={() => setDeleting(true)}><Icon name="trash" /></button>}
      </header>
      <div className="work">
        <div className="scroll" ref={scroll} tabIndex={-1} onScroll={(e) => { const s = e.currentTarget; follow.current = s.scrollHeight - s.scrollTop - s.clientHeight < 60 }}>
          {!task ? <div className="welcome"><Mark /><h2>What should be done in {project.name}?</h2><p>{rules(project)}. You can change this under Tools, next to the message box.</p></div>
            : <ol className="steps" aria-label="Activity">{steps.map((s, i) => <StepRow key={s.id} step={s} writing={running && i === steps.length - 1} onQuote={quote} onAgain={again} />)}{running && <li><Live modelRef={task.modelRef} speed={speeds[task.id] ?? null} state={task.decision ? 'Waits for your decision' : task.pausing ? 'Pausing after this step' : task.phase && task.phase !== 'working' ? PHASE[task.phase] : undefined} /></li>}</ol>}
        </div>
        {task && (!running || task.plan.length > 0 || task.changes.length > 0 || task.review === 'open' || !!task.rescue || task.parts.length > 0 || !!panel?.rescues.list.length || !!panel?.final || !!panel?.tryout || !!panel?.suggestions.length || !!panel?.troubles.length) && <Results key={task.id} task={task} running={running} panel={panel} />}
      </div>
      <div className="composer-wrap">
        {task?.decision && <DecisionCard key={task.decision.id} task={task} decision={task.decision} models={models} connections={connections} />}
        {asking[0] && <Approval key={asking[0].ask!.id} step={asking[0]} project={project} servers={servers} reload={brain.reload} />}
        {task && !running && <p className={`status ${task.state}`}>{task.state === 'done' ? (task.review === 'open' ? 'The model says it is finished. Check the changes, then accept or undo them.' : 'The model says it is finished.') : `${STATE[task.state]}.`}{task.review === 'accepted' || task.review === 'undone' ? ` Changes ${task.review}.` : ''}{task.timing && ` Took ${formatTime(task.timing.ms)}${task.timing.perSecond ? `, about ${formatSpeed(task.timing.perSecond)}` : ''}.`}</p>}
        <ErrorText text={error ?? check.error} />
        <SetupGuard off={sandbox.state === 'off'} />
        {!running && check.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send() }}>
          <AttachedFiles of={attached} />
          <textarea id="composer" ref={box} rows={1} aria-label="Task" placeholder={other ? `"${other.title}" is running. One task can run at a time.` : running ? 'Working. You can write a follow-up when it stops.' : task ? 'Ask for a follow-up' : 'Describe the task, for example: the tests fail, find out why and fix it'} value={text} disabled={!!other || running} onChange={(e) => { setText(e.target.value); setError(null) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && (settings.enterSends ? !e.shiftKey : e.ctrlKey)) { e.preventDefault(); send() } }} onPaste={attached.paste} />
          <div className="bar">
            <AttachButton of={attached} disabled={!!other || running} />
            <VoiceButton disabled={!!other || running} onError={setError} onText={(t) => insertAt(box, t, setText)} />
            <ModelOptions label="Main model" models={models} connections={connections} value={modelRef ?? ''} onChange={(v) => { if (v) setPicked(v) }} empty="Choose a model" />
            <HelpPicker rescue={rescueRef} onRescue={setRescue} planner={plannerRef} onPlanner={setPlanner} models={models.filter((m) => m.id !== modelRef && (!m.hidden || m.id === rescueRef))} connections={connections} disabled={running} follow={!!task} />
            <ToolMenu servers={servers} scope={task?.id ?? 'new-task'} place="task" project={project} onProject={brain.reload} noTools={false} onOpenSettings={() => onOpenSettings('Tools')} />
            <span className="grow" />
            {running ? <button type="button" className="primary" onClick={brain.stop}><Icon name="stop" /> Stop</button>
              : <button className="primary round" aria-label="Start" disabled={busy || !text.trim() || !!check.error || !!other}><Icon name="send" /></button>}
          </div>
        </form>
      </div>
      <p className="sr" role="status">{task ? stateOf(task) : ''}</p>
      {consents.length > 0 && <Dialog title={`Send code to ${consents.map((c) => c.name).join(' and ')}?`} onClose={() => setConsents([])}>
        <p>To work on "{project.name}", Zorqel sends your messages, the files the models read, the changes, and the output of commands to:</p>
        <ul className="notes">{consents.map((c) => <li key={c.connectionId}><strong>{c.name}</strong> at {c.host}, for {c.models.join(', ')}</li>)}</ul>
        <p className="hint">Zorqel skips .env files and private keys, and removes secrets it recognises. This detection is not perfect. You are asked once for this project and provider.</p>
        <footer><button type="button" data-focus onClick={() => setConsents([])}>Cancel</button><button type="button" className="primary" onClick={() => { setConsents([]); send(true) }}>Send and start</button></footer>
      </Dialog>}
      {deleting && task && <Confirm title="Delete task" text={`Delete "${task.title}" and its history?${task.review === 'open' ? ' The changed files stay as they are now, and you can no longer undo them.' : ''}`} action="Delete" onClose={() => setDeleting(false)}
        onYes={() => void run(async () => { await call('brain.removeTask', task.id); brain.open(null, project.id); await brain.reload() })} />}
    </main>
  )
}

const VERB: Record<string, string> = { read: 'Read', glob: 'Find files', grep: 'Search', edit: 'Edit', write: 'Write', shell: 'Run', report_stuck: 'Says it is stuck', search_notes: 'Look up notes', get_file: 'Get a file', find_pictures: 'Find pictures', start_test: 'Try out', use_test: 'Try', finish_test: 'Result of the test', ask_user: 'Asks you', ask_reviewers: 'Ask the reviewers', answer_findings: 'Answer the design review', confirm_findings: 'Confirm with tests', change_plan: 'Change the plan' }
const TOOL_STATE: Record<ToolStep['status'], string> = { preparing: 'preparing', waiting: 'needs your approval', running: 'running', done: '', failed: 'failed', denied: 'not allowed', held: 'held back', stopped: 'stopped' }

const StepRow = memo(function StepRow({ step: s, writing, onQuote, onAgain }: { step: Step; /** The model still writes it. */ writing: boolean; onQuote: (text: string) => void; onAgain: (text: string) => void }) {
  const time = [new Date(s.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })]
  if (s.kind === 'user') return <li className="step user">{s.files && <ul className="files">{s.files.map((f) => <li key={f.id}>{f.kind === 'image' ? <Picture file={f} /> : <Icon name="file" />}{f.name} <span className="hint">{formatSize(f.size)}</span></li>)}</ul>}<Said text={s.text} onQuote={onQuote} first={<Act icon="retry" name="Use again" hint="Put this text into the message box again" onClick={() => onAgain(s.text)} />} facts={time}><div className="plain">{s.text}</div></Said></li>
  if (s.kind === 'text') return s.text.trim() ? <li className="step"><Said text={s.text} off={writing} onQuote={onQuote} facts={time}><Markdown text={s.text} /></Said></li> : null
  if (s.kind === 'reasoning') return s.text.trim() ? <li className="step"><details className="reasoning"><summary>{s.ms && s.ms >= 100 ? `Thought for ${formatTime(s.ms)}` : 'Reasoning'}</summary><div>{s.text}</div></details></li> : null
  if (s.kind === 'note') return <li className="step"><div className={s.level === 'error' ? 'error' : 'hint'} role={s.level === 'error' ? 'alert' : undefined}>{s.text}{s.detail && <details><summary>Details</summary><code>{s.detail}</code></details>}</div></li>
  const state = [s.exit ? `exit code ${s.exit}` : TOOL_STATE[s.status], s.ms !== undefined && s.ms >= 1000 ? formatTime(s.ms) : ''].filter(Boolean).join(', ')
  return (
    <li className="step"><details className={`tool ${s.status}`}>
      <summary><strong>{s.by === 'zorqel' ? 'Zorqel runs again' : s.server ?? VERB[s.tool] ?? s.tool}</strong> <code>{s.target}</code>{state && <span> · {state}</span>}</summary>
      {s.patch && <Diff patch={s.patch} />}
      {s.input && <pre tabIndex={0}>{s.input}</pre>}
      {s.pictures && s.pictures.length > 0 && <Pictures ids={s.pictures} />}
      {s.output && !(s.patch && s.status === 'done') && <pre tabIndex={0}>{s.output}</pre>}
    </details></li>
  )
})

const MAX_LINES = 3000
function Diff({ patch }: { patch: string }) {
  const lines = patch.split('\n').filter((l) => !/^(Index: |={10,}|--- |\+\+\+ |diff --git |\\ No newline)/.test(l))
  if (lines.at(-1) === '') lines.pop()
  return <pre className="diff" tabIndex={0}>{lines.slice(0, MAX_LINES).map((l, i) => <span key={i} className={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : undefined}>{l || ' '}{'\n'}</span>)}{lines.length > MAX_LINES && <span className="hunk">{lines.length - MAX_LINES} more lines are not shown.</span>}</pre>
}

function Approval({ step, project, servers, reload }: { step: ToolStep; project: BrainProject; servers: McpServer[]; reload: () => Promise<void> }) {
  const [note, setNote] = useState('')
  const { busy, error, run } = useAction()
  const ask = step.ask!
  const reply = (decision: 'once' | 'always' | 'deny') => void run(async () => { await call('brain.reply', { id: ask.id, decision, ...(note.trim() ? { note: note.trim() } : {}) }); if (decision === 'always') setTimeout(() => void reload(), 300) })
  const command = step.tool === 'shell' || step.tool === 'start_test'
  const covers = ask.always === 'edits' ? `all changes to files in ${project.name}, also deleting. Undo brings them back. Zorqel still asks about files with passwords or keys`
    : ask.always === 'sites' ? `${step.tool === 'find_pictures' ? 'searching and getting pictures from Wikimedia Commons' : command ? 'these web sites, for commands and files' : 'getting files from this web site'} in ${project.name}. You can take it back in the project settings`
    : ask.always === 'packages' ? `packages for ${project.name} from sites such as PyPI and npm. They stay in this project and run only in the sandbox, but a harmful one could send files of the project away`
    : ask.always === 'shell' ? `all commands in ${project.name}, also those that delete files in it. They run in the sandbox and cannot reach the rest of your device. Zorqel still asks when one may read passwords or keys`
    : `all tools of ${servers.find((s) => s.id === ask.always)?.name ?? 'this server'}, in every chat and task`
  return (
    <section className="approval" aria-label="Approval">
      <h2>{step.tool === 'get_file' ? 'Get this file from the internet?' : step.tool === 'find_pictures' ? 'Search for pictures?' : command ? 'Run this command?' : ['edit', 'write'].includes(step.tool) ? 'Allow this change?' : step.server ? 'Allow this tool?' : 'Allow this?'}</h2>
      {ask.reasons.map((r) => <p key={r} className="warn">{r}</p>)}
      {command ? <pre className="input" tabIndex={0}>{step.target}</pre> : step.server ? <p><strong>{step.target}</strong> from <strong>{step.server}</strong></p> : <p className="mono">{step.target}</p>}
      {step.input && <pre className="input" tabIndex={0}>{step.input}</pre>}
      {step.patch && <Diff patch={step.patch} />}
      <ErrorText text={error} />
      <div className="row">
        <input aria-label="Reason if you deny" placeholder="If you deny: tell the model why (optional)" value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} />
        <button type="button" disabled={busy} onClick={() => reply('deny')}>Deny</button>
        {ask.always && <button type="button" disabled={busy} onClick={() => reply('always')}>Always allow</button>}
        <button type="button" className="primary" disabled={busy} onClick={() => reply('once')}>Allow</button>
      </div>
      <p className="hint">{ask.always ? `"Always allow" covers ${covers}.${ask.always === 'sites' ? '' : ' You can go back to "Ask" under Tools.'}` : 'Zorqel always asks about this kind of step.'}</p>
    </section>
  )
}

const MARK = { added: 'new', modified: 'changed', deleted: 'deleted' }

function Results({ task, running, panel }: { task: Task; running: boolean; panel: Panel | null }) {
  const [diff, setDiff] = useState<{ file: string; value: FileDiff } | null>(null)
  const [undoing, setUndoing] = useState<ChangedFile | 'all' | null>(null)
  const [result, setResult] = useState<UndoResult | null>(null)
  const { busy, error, run } = useAction()
  const undo = (files: string[] | null, force: string[] = []) => void run(async () => {
    const r = await call('brain.undo', { taskId: task.id, files, force })
    if (r.kept.length || r.failed.length) setResult(r)
  })
  const open = task.review === 'open' && !running
  return (
    <aside className="results" aria-label="Plan and changes">
      {panel && <RescuePanel task={task} panel={panel} running={running} />}
      {panel?.tryout && <TryoutPanel tryout={panel.tryout} />}
      {task.parts.length > 0 && <Parts parts={task.parts} />}
      {task.plan.length > 0 && <section><h2>Plan</h2><ol className="plan">{task.plan.map((p, i) => <li key={i} className={p.status}><span className="sr">{p.status === 'done' ? 'Done: ' : p.status === 'doing' ? 'Now: ' : 'Next: '}</span>{p.text}</li>)}</ol></section>}
      <section>
        <h2>Changed files</h2>
        {!running && panel?.verified && (task.changes.length > 0 || panel.verified.ok) && <p className={panel.verified.ok ? 'good' : 'hint'}>{panel.verified.ok ? 'Verified. ' : 'Not verified. '}{panel.verified.reason}</p>}
        {!running && panel?.verified?.ok && <p className="hint">Tests show only what they check. Zorqel cannot tell whether they check enough.</p>}
        {!task.changes.length && <p className="hint">None{running ? ' yet' : ''}.</p>}
        <ul className="changes">{task.changes.map((c) => (
          <li key={c.file}>
            <button type="button" className="ghost" disabled={task.review !== 'open'} title={`Show changes in ${c.file}`} onClick={() => void run(async () => setDiff({ file: c.file, value: await call('brain.diff', { taskId: task.id, file: c.file }) }))}><span className="mono">{c.file}</span>
              <span className="hint">{MARK[c.status]}{!c.binary && <> <ins>+{c.additions}</ins> <del>−{c.deletions}</del></>}{c.conflict && ' · also changed outside this task'}</span></button>
            {open && <button type="button" className="ghost" aria-label={`Undo ${c.file}`} disabled={busy} onClick={() => setUndoing(c)}>Undo</button>}
          </li>
        ))}</ul>
        <ErrorText text={error} />
        {open && task.changes.length > 0 && <div className="row"><button type="button" disabled={busy} onClick={() => setUndoing('all')}>Undo all</button><button type="button" className="primary" disabled={busy} onClick={() => void run(() => call('brain.accept', task.id))}>Accept changes</button></div>}
      </section>
      {panel?.final && <FinalPanel final={panel.final} />}
      {panel && <Records task={task} panel={panel} />}
      {task.skipped.length > 0 && task.review === 'open' && <details className="hint"><summary>Not covered by undo ({task.skipped.length})</summary><ul>{task.skipped.map((s) => <li key={s} className="mono">{s}</li>)}</ul></details>}
      {diff && <Dialog title={diff.file} wide onClose={() => setDiff(null)}>{diff.value.binary ? <p>This file is binary or too large to show.</p> : <Diff patch={diff.value.patch} />}</Dialog>}
      {undoing && <Confirm title={undoing === 'all' ? 'Undo all changes' : 'Undo this change'} action="Undo" onClose={() => setUndoing(null)}
        text={`${undoing === 'all' ? `Put ${task.changes.length === 1 ? 'the file' : `all ${task.changes.length} files`} back as before the task?` : `Put ${undoing.file} back as before the task?`} The model's version is not kept. Your own changes to other files stay.`} onYes={() => undo(undoing === 'all' ? null : [undoing.file])} />}
      {result && <Dialog title="Some files were not undone" onClose={() => setResult(null)}>
        {result.kept.length > 0 && <><p>These files were also changed outside this task, so Zorqel kept them. Undoing them discards those changes too.</p><ul className="notes">{result.kept.map((f) => <li key={f} className="mono">{f}</li>)}</ul></>}
        {result.failed.length > 0 && <><p>These could not be restored. You can try again.</p><ul className="notes">{result.failed.map((f) => <li key={f.file}><span className="mono">{f.file}</span>: {f.reason}</li>)}</ul></>}
        <footer>{result.kept.length > 0 && <button type="button" className="danger" onClick={() => { const { kept } = result; setResult(null); undo(kept, kept) }}>Undo these too</button>}<button type="button" data-focus onClick={() => setResult(null)}>Keep them</button></footer>
      </Dialog>}
    </aside>
  )
}

const ROLES: Record<string, string> = { main: 'main model', rescue: 'rescue model', final: 'final check', note: 'writer of a note', handover: 'model for a handed over problem', eyes: 'looks at pictures', design: 'design reviewer' }
const RULE: Record<TroubleRule, string> = { loop: 'Repeated call', same_error: 'Repeated error', fix_attempts: 'Fixes that do not help', unfinished: 'Finished too early', reported: 'Says it is stuck', manual: 'You asked for help', no_progress: 'No progress', endless_thinking: 'Long thinking', unsupported_claim: 'Unconfirmed claim' }
function Records({ task, panel }: { task: Task; panel: Panel }) {
  const { run } = useAction()
  const { spend, sources } = panel
  const usd = spend.task.usd > 0 || spend.day.usd > 0, unpriced = spend.task.tokens > 0
  return (
    <>
      {panel.troubles.length > 0 && <section aria-label="Noticed by Zorqel"><h2>Noticed by Zorqel</h2><ul className="findings">{panel.troubles.map((t) => <li key={t.id}><strong>{RULE[t.rule]}</strong><p>{t.found}</p><p className="hint">Zorqel {t.action}.</p></li>)}</ul></section>}
      {panel.notes.length > 0 && <section aria-label="Notes used"><h2>Notes used</h2><ul className="findings">{panel.notes.map((n) => <li key={n.id}>{n.situation}<p className="hint">{n.general ? 'General lesson' : 'Project note'}{n.model && `, by ${n.model}`}{task.state !== 'running' && task.state !== 'waiting' && ` · this task ${{ helped: 'passed', failed: 'failed', unknown: 'was not verified' }[n.outcome]}`}</p></li>)}</ul></section>}
      {panel.suggestions.length > 0 && <Suggestions notes={panel.suggestions} reload={async () => { await call('brain.refreshPanel', task.id) }} />}
      {(usd || unpriced) && <section aria-label="Cloud spending"><h2>Cloud spending</h2>
        {usd && <p className="hint">This task ≈ {formatCost(spend.task.usd)} of {formatCost(spend.limits.taskUsd)}. Today ≈ {formatCost(spend.day.usd)} of {formatCost(spend.limits.dayUsd)}.</p>}
        {unpriced && <p className="hint">Without a known price: {formatCount(spend.task.tokens)} of {formatCount(spend.limits.taskTokens)} tokens for this task.</p>}</section>}
      {task.state !== 'running' && task.state !== 'waiting' && <label className="kind">Kind of task, for the progress page<select value={task.type} onChange={(e) => void run(() => call('brain.setType', { taskId: task.id, type: e.target.value as TaskType }))}>{Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
      <ExportErrors task={task.id} />
      {sources.length > 0 && <details className="hint"><summary>Models that took part ({sources.length})</summary><ul>{sources.map((s, i) => <li key={i}>{s.model} at {s.host}: {s.calls} {s.calls === 1 ? 'call' : 'calls'} as {s.roles.map((r) => ROLES[r] ?? r).join(' and ')}.</li>)}</ul></details>}
    </>
  )
}

/** For a report on GitHub. The file is made from lists of what may be in it, so nothing of the user can be. */
function ExportErrors({ task }: { task: string }) {
  const [saved, setSaved] = useState(false)
  const { busy, error, run } = useAction()
  return (
    <div className="hint">
      <button type="button" disabled={busy} title="Only errors of Zorqel, the model and the commands. Without your messages, file names, code, addresses and keys." onClick={() => void run(async () => { setSaved(false); setSaved(!!(await call('brain.errors', task))) })}>Export error logs</button>
      {saved && <span role="status"> Saved</span>}
      <ErrorText text={error} />
    </div>
  )
}
