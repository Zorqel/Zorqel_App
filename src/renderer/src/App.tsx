import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppEvent, ApprovalRequest, Chat, Connection, McpServer, Message, Model, Project, SearchHit, Settings as SettingsType, SettingsTab, Speed } from '../../shared/types'
import { call } from './api'
import { UpdateNotice } from './Update'
import { BrainList, BrainView, useBrain } from './Brain'
import { ProgressView } from './Learning'
import { ChatView } from './Chat'
import { LocalNotice } from './LocalModels'
import { Markdown } from './markdown'
import { ShareNotice } from './Share'
import { ProjectDialog } from './Project'
import { Settings } from './Settings'
import { Confirm, Dialog, Icon, Mark } from './ui'

export interface PreviewState { kind: string; source: string }

export function App() {
  const [chats, setChats] = useState<Chat[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [connections, setConnections] = useState<Connection[]>([])
  const [models, setModels] = useState<Model[]>([])
  const [servers, setServers] = useState<McpServer[]>([])
  const [settings, setSettings] = useState<SettingsType | null>(null)
  const [chatId, setChatId] = useState<string | null>(null)
  /** Changes when another chat is opened, but not when a new chat gets its first message. */
  const [session, setSession] = useState(0)
  const [messages, setMessages] = useState<Message[]>([])
  const [view, setView] = useState<'chat' | 'brain' | 'progress' | 'settings'>('chat')
  /** Where Settings returns to. */
  const [area, setArea] = useState<'chat' | 'brain'>('chat')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([])
  const [project, setProject] = useState<Project | 'new' | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<Chat | null>(null)
  const [deleting, setDeleting] = useState<Chat | null>(null)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('Connections')
  const [speeds, setSpeeds] = useState<Record<string, Speed | null>>({})
  const [notice, setNotice] = useState<string | null>(null)
  const brain = useBrain(setNotice)
  const current = useRef<string | null>(null)
  const search = useRef<HTMLInputElement>(null)
  current.current = chatId

  const fail = useCallback((e: unknown) => setNotice((e as Error).message), [])
  const reloadChats = useCallback(async () => setChats(await call('chats.list')), [])
  const reloadModels = useCallback(async () => { setConnections(await call('connections.list')); setModels(await call('models.list')) }, [])
  const reloadProjects = useCallback(async () => setProjects(await call('projects.list')), [])
  const reloadMessages = useCallback(async (id: string) => { const list = await call('chats.messages', id); if (current.current === id) setMessages(list) }, [])

  useEffect(() => {
    void Promise.all([call('settings.get').then(setSettings), reloadChats(), reloadModels(), reloadProjects(), call('mcp.list').then(setServers)]).catch(fail)
  }, [reloadChats, reloadModels, reloadProjects, fail])

  useEffect(() => {
    // Small pieces are collected and drawn once per frame, so fast replies stay smooth.
    let pending = [] as Extract<AppEvent, { type: 'delta' }>[]
    let frame = 0
    const flush = () => {
      frame = 0
      const batch = pending
      pending = []
      setMessages((list) => list.map((m) => {
        const pieces = batch.filter((d) => d.messageId === m.id)
        if (!pieces.length || m.status !== 'streaming') return m
        const next = { ...m }
        for (const d of pieces) if (next[d.kind].length >= d.at) next[d.kind] = next[d.kind].slice(0, d.at) + d.text
        return next
      }))
    }
    const off = window.zorqel.onEvent((event: AppEvent) => {
      if (event.type === 'delta') {
        if (event.chatId !== current.current) return
        pending.push(event)
        frame ||= requestAnimationFrame(flush)
      } else if (event.type === 'message') {
        if (event.message.chatId === current.current) setMessages((list) => list.map((m) => (m.id === event.message.id ? event.message : m)))
      } else if (event.type === 'chat') {
        void reloadChats()
        if (event.chat.id === current.current) void reloadMessages(event.chat.id)
      } else if (event.type === 'speed') setSpeeds((s) => ({ ...s, [event.id]: event.speed }))
      else if (event.type === 'models') void reloadModels()
      else if (event.type === 'approval') setApprovals((a) => [...a, event.request])
      else if (event.type === 'approval_closed') setApprovals((a) => a.filter((x) => x.id !== event.id))
      else if (event.type === 'mcp') setServers(event.servers)
    })
    return () => { off(); cancelAnimationFrame(frame) }
  }, [reloadChats, reloadMessages, reloadModels])

  const openSettings = useCallback((tab: SettingsTab = 'Connections') => { setSettingsTab(tab); setView('settings') }, [])
  const open = useCallback((id: string | null) => {
    current.current = id
    setChatId(id); setSession((n) => n + 1); setMessages([]); setView('chat'); setArea('chat'); setPreview(null); setMenu(null)
    if (id) void reloadMessages(id).catch(fail)
  }, [reloadMessages, fail])

  // Kept in the settings, so it is the same after a restart.
  const flip = useRef(() => {})
  flip.current = () => { if (!settings) return; const next = { ...settings, sidebar: !settings.sidebar }; setSettings(next); void call('settings.set', next).catch(fail) }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return
      if (e.key === 'n') { if (area === 'brain') { setView('brain'); brain.open(null) } else open(null) }
      else if (e.key === 'k') { if (area === 'brain') setView('chat'); setArea('chat'); setTimeout(() => search.current?.focus()) }
      else if (e.key === ',') openSettings()
      else if (e.key === 'b') flip.current()
      else if (e.key === '.' && area === 'brain') brain.stop()
      else if (e.key === '.' && current.current) void call('chats.stop', current.current)
      else if (e.key === 'l') { setView(area); setTimeout(() => document.getElementById('composer')?.focus()) } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, openSettings, area, brain.open, brain.stop])

  useEffect(() => {
    if (!query.trim()) { setHits(null); return }
    const timer = setTimeout(() => void call('chats.search', query).then(setHits).catch(fail), 150)
    return () => clearTimeout(timer)
  }, [query, fail])

  useEffect(() => {
    if (!menu) return
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest?.('.menu-wrap') || (e as KeyboardEvent).key === 'Escape') setMenu(null) }
    window.addEventListener('mousedown', close); window.addEventListener('keydown', close)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', close) }
  }, [menu])

  if (!settings) return null
  const name = settings.sidebar ? 'Hide the sidebar' : 'Show the sidebar'
  const toggle = <button type="button" className="ghost toggle" aria-label={name} aria-expanded={settings.sidebar} title={`${name} (Ctrl+B)`} onClick={() => flip.current()}><Icon name="sidebar" />{!settings.sidebar && brain.waiting && <span className="dot" role="img" aria-label="Brain needs your approval" />}</button>
  const chat = chats.find((c) => c.id === chatId) ?? null

  const item = (c: Chat, snippet?: string) => (
    <li key={c.id} className="menu-wrap">
      <button type="button" className="chat-item" aria-current={c.id === chatId && view === 'chat' ? 'page' : undefined} onClick={() => open(c.id)}>
        <span className="title">{c.pinned && <Icon name="pin" />}{c.title}</span>{snippet && <span className="snippet">{snippet}</span>}
      </button>
      <button type="button" className="ghost dots" aria-label={`Options for ${c.title}`} aria-expanded={menu === c.id} onClick={() => setMenu(menu === c.id ? null : c.id)}><Icon name="more" /></button>
      {menu === c.id && (
        <div className="menu">
          <button type="button" autoFocus onClick={() => { setMenu(null); void call('chats.update', { id: c.id, pinned: !c.pinned }).then(reloadChats, fail) }}>{c.pinned ? 'Unpin' : 'Pin'}</button>
          <button type="button" onClick={() => { setMenu(null); setRenaming(c) }}>Rename</button>
          <button type="button" onClick={() => { setMenu(null); void call('chats.export', c.id).then((f) => { if (f) setNotice(`Saved to ${f}`) }, fail) }}>Export as Markdown</button>
          <button type="button" className="danger" onClick={() => { setMenu(null); setDeleting(c) }}>Delete</button>
        </div>
      )}
    </li>
  )
  const group = (title: string, list: Chat[]) => list.length > 0 && <section key={title}><h2>{title}</h2><ul>{list.map((c) => item(c))}</ul></section>
  const day = new Date().setHours(0, 0, 0, 0)
  const rest = chats.filter((c) => !c.pinned && !c.projectId)

  return (
    <div className={`app${settings.sidebar ? '' : ' narrow'}`}>
      {!settings.sidebar && <div className="rail"><Mark />{toggle}</div>}
      <nav className="side" hidden={!settings.sidebar} aria-label={area === 'chat' ? 'Chats' : 'Tasks'}>
        <div className="brand"><Mark />{toggle}</div>
        <div className="areas">
          <button type="button" aria-pressed={area === 'chat'} onClick={() => { setArea('chat'); setView('chat') }}>Chat</button>
          <button type="button" aria-pressed={area === 'brain'} onClick={() => { setArea('brain'); setView('brain') }}>Brain{brain.waiting && <span className="dot" role="img" aria-label="needs your approval" />}</button>
        </div>
        {area === 'brain' ? <BrainList brain={brain} active={view === 'brain'} onOpen={() => setView('brain')} progress={view === 'progress'} onProgress={() => setView('progress')} /> : <>
        <button type="button" className="new" onClick={() => open(null)}><Icon name="plus" /> New chat</button>
        <label className="search"><Icon name="search" /><input ref={search} type="search" placeholder="Search chats" aria-label="Search chats" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setQuery('') }} /></label>
        <div className="lists">
          {hits ? <section><h2>Results</h2>{hits.length ? <ul>{hits.map((h) => item(h.chat, h.snippet))}</ul> : <p className="empty">Nothing found.</p>}</section> : <>
            {group('Pinned', chats.filter((c) => c.pinned))}
            <section>
              <h2>Projects <button type="button" className="ghost" aria-label="New project" onClick={() => setProject('new')}><Icon name="plus" /></button></h2>
              {projects.map((p) => (
                <details key={p.id} open={chat?.projectId === p.id || undefined}>
                  <summary><Icon name="folder" /><span>{p.name}</span></summary>
                  <ul>{chats.filter((c) => c.projectId === p.id && !c.pinned).map((c) => item(c))}</ul>
                  <div className="row small"><button type="button" className="ghost" onClick={() => void call('chats.create', { projectId: p.id, modelRef: null }).then(async (c) => { await reloadChats(); open(c.id) }, fail)}>New chat here</button><button type="button" className="ghost" onClick={() => setProject(p)}>Edit project</button></div>
                </details>
              ))}
            </section>
            {group('Today', rest.filter((c) => c.updatedAt >= day))}
            {group('Last 7 days', rest.filter((c) => c.updatedAt < day && c.updatedAt >= day - 6 * 864e5))}
            {group('Older', rest.filter((c) => c.updatedAt < day - 6 * 864e5))}
          </>}
        </div></>}
        {view !== 'settings' && <LocalNotice onOpen={() => openSettings('Models')} />}
        {view !== 'settings' && <ShareNotice onOpen={() => openSettings('Models')} />}
        <UpdateNotice />
        <button type="button" className="ghost settings-link" aria-current={view === 'settings' ? 'page' : undefined} onClick={() => openSettings()}><Icon name="gear" /> Settings</button>
      </nav>

      {view === 'settings'
        ? <Settings key={settingsTab} tab={settingsTab} connections={connections} models={models} servers={servers} settings={settings} onSettings={setSettings} reload={reloadModels} onClose={() => setView(area)} />
        : view === 'progress' ? <ProgressView />
        : view === 'brain' ? <BrainView key={`${brain.projectId}/${brain.session}`} brain={brain} connections={connections} models={models} servers={servers} speeds={speeds} settings={settings} onOpenSettings={openSettings} />
        : <ChatView key={session} chat={chat} project={projects.find((p) => p.id === chat?.projectId) ?? null} messages={messages} connections={connections} models={models} servers={servers} speed={(chatId && speeds[chatId]) || null} settings={settings}
            lastModel={chats.find((c) => c.modelRef && models.some((m) => m.id === c.modelRef))?.modelRef ?? null}
            onOpenSettings={openSettings} onPreview={(kind, source) => setPreview({ kind, source })} onCreated={async (c) => { current.current = c.id; setChatId(c.id); await reloadChats() }} onOpen={async (c) => { await reloadChats(); open(c.id) }} reload={reloadMessages} />}
      {preview && view === 'chat' && <Preview preview={preview} onClose={() => setPreview(null)} />}

      {notice && <div className="notice" role="status"><span>{notice}</span><button type="button" className="ghost" aria-label="Dismiss" onClick={() => setNotice(null)}><Icon name="close" /></button></div>}
      {approvals[0] && <Approval key={approvals[0].id} request={approvals[0]} chat={chats.find((c) => c.id === approvals[0]!.chatId)?.title ?? ''} onError={fail} />}
      {project && <ProjectDialog project={project === 'new' ? null : project} onClose={() => setProject(null)} reload={async () => { await reloadProjects(); await reloadChats() }} />}
      {renaming && <Rename chat={renaming} onClose={() => setRenaming(null)} onSave={(title) => void call('chats.update', { id: renaming.id, title }).then(reloadChats, fail)} />}
      {deleting && <Confirm title="Delete chat" text={`Delete "${deleting.title}" and its attachments? This cannot be undone.`} action="Delete" onClose={() => setDeleting(null)}
        onYes={() => void call('chats.remove', deleting.id).then(async () => { if (deleting.id === chatId) open(null); setHits((h) => h?.filter((x) => x.chat.id !== deleting.id) ?? null); await reloadChats() }, fail)} />}
    </div>
  )
}

function Rename({ chat, onClose, onSave }: { chat: Chat; onClose: () => void; onSave: (t: string) => void }) {
  const [title, setTitle] = useState(chat.title)
  return (
    <Dialog title="Rename chat" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave(title); onClose() }}>
        <label>Name<input data-focus value={title} maxLength={200} onFocus={(e) => e.target.select()} onChange={(e) => setTitle(e.target.value)} /></label>
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={!title.trim()}>Save</button></footer>
      </form>
    </Dialog>
  )
}

function Approval({ request, chat, onError }: { request: ApprovalRequest; chat: string; onError: (e: unknown) => void }) {
  const reply = (decision: 'once' | 'always' | 'deny') => void call('approvals.reply', { id: request.id, decision }).catch(onError)
  return (
    <Dialog title="Allow this tool?" onClose={() => reply('deny')}>
      <p>In "{chat}", the model wants to use <strong>{request.tool}</strong> from <strong>{request.server}</strong>.</p>
      {request.description && <details><summary>What the server says it does</summary><p className="hint">{request.description}</p></details>}
      <p className="label">Input</p><pre className="input" tabIndex={0}>{request.input}</pre>
      <footer><button type="button" data-focus onClick={() => reply('deny')}>Deny</button><button type="button" onClick={() => reply('always')}>Always allow</button><button type="button" className="primary" onClick={() => reply('once')}>Allow</button></footer>
      <p className="hint">"Always allow" covers all tools of {request.server}, in every chat and task, until you choose "Ask" again under Tools next to the message box.</p>
    </Dialog>
  )
}

function Preview({ preview, onClose }: { preview: PreviewState; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const page = preview.kind === 'html' || preview.kind === 'svg'
  useEffect(() => {
    setUrl(null)
    if (page) void call('preview.create', { kind: preview.kind as 'html' | 'svg', source: preview.source }).then(setUrl)
  }, [preview, page])
  return (
    <aside className="preview" aria-label="Preview">
      <header><h2>Preview</h2><button type="button" className="ghost" aria-label="Close preview" onClick={onClose}><Icon name="close" /></button></header>
      {page ? url && <iframe title="Preview" src={url} sandbox="allow-scripts" referrerPolicy="no-referrer" /> : <div className="preview-md"><Markdown text={preview.source} /></div>}
      {page && <p className="hint">Runs in isolation, without internet access or access to your data.</p>}
    </aside>
  )
}
