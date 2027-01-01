import { useEffect, useState } from 'react'
import type { BrainProject, McpServer, Permission, Speed } from '../../shared/types'
import { call, formatTime } from './api'
import { useLoading } from './Monitor'
import { Dialog, ErrorText, useAction } from './ui'

interface Props {
  servers: McpServer[]
  /** The chat or task, or a name for one that does not exist yet. */
  scope: string; place: 'chat' | 'task'
  /** In Brain: the project whose files and commands are covered. */
  project?: BrainProject; onProject?: () => Promise<void>
  noTools: boolean; onOpenSettings: () => void
}

/** Turns tools on and off, and says what may run without asking, next to the message box. */
export function ToolMenu({ servers, scope, place, project, onProject, noTools, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false)
  const [here, setHere] = useState<string[]>([])
  const { error, run } = useAction()
  useEffect(() => { if (open) void call('tools.here', scope).then(setHere) }, [open, scope])
  const usable = (s: McpServer) => s.enabled && !(project?.localOnly && s.web)
  const on = servers.filter(usable).length
  const permission = (group: string, name: string, always: boolean) => (
    <select aria-label={`Permission for ${name}`} value={always ? 'always' : here.includes(group) ? 'here' : 'ask'} onChange={(e) => {
      const mode = e.target.value as Permission
      void run(async () => { await call('tools.permit', { group, mode, scope, ...(project ? { projectId: project.id } : {}) }); setHere(await call('tools.here', scope)); if (project) await onProject?.() })
    }}><option value="ask">Ask</option><option value="here">Allow in this {place}</option><option value="always">Always allow</option></select>
  )
  return (
    <>
      <button type="button" className="ghost" onClick={() => setOpen(true)}>{on ? `Tools: ${on}` : 'Tools'}</button>
      {open && <Dialog title="Tools" onClose={() => setOpen(false)}>
        {noTools && <p className="warn">The chosen model cannot use tools.</p>}
        <ul className="tool-list">
          {project && <>
            <li aria-label="Change files"><span><strong>Change files</strong><span className="hint">In {project.name}</span></span>{permission('edits', 'Change files', project.edits === 'always')}</li>
            <li aria-label="Run commands"><span><strong>Run commands</strong><span className="hint">In {project.name}</span></span>{permission('shell', 'Run commands', project.shell === 'always')}</li>
            <li aria-label="Install packages"><span><strong>Install packages</strong><span className="hint">Only into {project.name}, from sites such as PyPI and npm</span></span>{permission('packages', 'Install packages', project.packages === 'always')}</li>
            <li aria-label="Internet in the sandbox"><span><strong>Internet in the sandbox</strong><span className="hint">For commands, tests and programs in {project.name}</span></span>
              <select aria-label="Internet in the sandbox" value={project.online ? 'online' : 'offline'} onChange={(e) => { const online = e.target.value === 'online'; void run(async () => { await call('brain.updateProject', { id: project.id, online }); await onProject?.() }) }}><option value="offline">Offline</option><option value="online">Online</option></select></li>
          </>}
          {servers.map((s) => (
            <li key={s.id} aria-label={s.name}>
              <label className="check"><input type="checkbox" checked={s.enabled} onChange={(e) => { const enabled = e.target.checked; void run(() => call('mcp.setEnabled', { id: s.id, enabled })) }} />
                <span><strong>{s.name}</strong><span className={`hint${s.state === 'error' ? ' bad' : ''}`}>{s.enabled && project?.localOnly && s.web ? 'Online service, not used in a local-only project' : { off: 'Off', connecting: 'Starting…', ready: `${s.tools.length} ${s.tools.length === 1 ? 'tool' : 'tools'}`, error: s.error }[s.state]}</span></span></label>
              {s.enabled && permission(s.id, s.name, s.mode === 'always')}
            </li>
          ))}
        </ul>
        {project?.online && <p className="warn" role="status">Online: everything the model starts in this project can use the internet. A harmful package or program could send files of the project away, also .env files, or a picture of your screen. Your home network, your other files and the keys in Zorqel stay closed. Turn it off when you no longer need it.</p>}
        {!servers.length && <p className="hint">No tool servers yet. Settings has ready-made ones, such as Python, files and a browser.</p>}
        <p className="hint">Tool servers are on or off for all chats and tasks. "Always allow" covers all tools of a server everywhere, until you choose "Ask" again.{project && ' For files and commands it covers this project, also when a step deletes something in it. Commands run in the sandbox and cannot reach the rest of your device. Zorqel still asks when a step may read passwords or keys, and when a command may publish something while the sandbox is online.'}</p>
        <ErrorText text={error} />
        <footer><button type="button" onClick={() => { setOpen(false); onOpenSettings() }}>More tools</button><button type="button" className="primary" onClick={() => setOpen(false)}>Done</button></footer>
      </Dialog>}
    </>
  )
}

const PHASE: Record<Speed['phase'], string> = { reading: 'Reading', thinking: 'Thinking', writing: 'Writing', preparing: 'Preparing a tool call' }

/** What the model does right now. The speed is an estimate, because servers count exactly only at the end. */
export function Live({ speed, state, modelRef = null }: { speed: Speed | null; state?: string | undefined; modelRef?: string | null }) {
  const loading = useLoading(modelRef, !speed || (speed.phase === 'reading' && speed.read === undefined))
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t) }, [])
  return <span className="live"><span className="pulse" aria-hidden="true" />{state && <strong>{state}</strong>}{loading ? <span className="hint">The model is loading. This can take a minute.{speed && ` · ${formatTime(Math.max(0, Math.floor((now - speed.since) / 1000) * 1000))}`}</span> : speed && <span className="hint">{PHASE[speed.phase]}{speed.read !== undefined && ` ${Math.round(speed.read * 100)}%`}{speed.perSecond !== null && ` · ≈ ${formatSpeed(speed.perSecond)}`} · {formatTime(Math.max(0, Math.floor((now - speed.since) / 1000) * 1000))}</span>}</span>
}
export const formatSpeed = (n: number): string => `${n < 10 ? n.toFixed(1) : Math.round(n)} tokens/s`
