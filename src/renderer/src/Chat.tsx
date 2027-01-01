import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AttachmentInfo, Chat, Connection, McpServer, Message, Model, Project, Settings, Speed, ToolActivity } from '../../shared/types'
import { call, formatContext, formatSize, formatTime } from './api'
import { readFile } from './files'
import { copy, Markdown } from './markdown'
import { ModelOptions, pickable } from './Settings'
import { Live, ToolMenu } from './Tools'
import { ErrorText, Icon, Mark, useAction } from './ui'

interface Props {
  chat: Chat | null; project: Project | null; messages: Message[]; connections: Connection[]; models: Model[]; servers: McpServer[]; speed: Speed | null; settings: Settings; lastModel: string | null
  onOpenSettings: (tab?: 'Connections' | 'Tools') => void; onPreview: (kind: string, source: string) => void; onCreated: (chat: Chat) => Promise<void>; reload: (chatId: string) => Promise<void>
}

export function ChatView({ chat, project, messages, connections, models, servers, speed, settings, lastModel, onOpenSettings, onPreview, onCreated, reload }: Props) {
  const valid = (id: string | null | undefined) => (id && models.some((m) => m.id === id) ? id : null)
  const [picked, setPicked] = useState<string | null>(null)
  const modelRef = valid(picked) ?? valid(chat?.modelRef) ?? valid(settings.defaultModel) ?? valid(lastModel) ?? pickable(models, null)[0]?.id ?? models[0]?.id ?? null
  const model = models.find((m) => m.id === modelRef) ?? null
  const [text, setText] = useState('')
  const [files, setFiles] = useState<AttachmentInfo[]>([])
  const [dragging, setDragging] = useState(false)
  const { busy, error, run, setError } = useAction()
  const box = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const fileInput = useRef<HTMLInputElement>(null)
  const running = messages.at(-1)?.status === 'streaming'

  useLayoutEffect(() => { const s = scroll.current; if (s && follow.current) s.scrollTop = s.scrollHeight }, [messages])
  useLayoutEffect(() => { const b = box.current; if (b) { b.style.height = 'auto'; b.style.height = `${Math.min(b.scrollHeight, 260)}px` } }, [text])
  useEffect(() => { box.current?.focus() }, [])
  useEffect(() => { if (modelRef) void call('models.context', modelRef).catch(() => {}) }, [modelRef])

  const add = (list: Iterable<File>) => void run(async () => {
    const problems: string[] = []
    for (const file of list) {
      try {
        const read = await readFile(file)
        if (read.kind === 'image' && model?.images === 'no') throw new Error(`${model.name} cannot read images. Choose another model first.`)
        const saved = await call('attachments.add', read)
        setFiles((f) => [...f, saved])
      } catch (e) { problems.push((e as Error).message) }
    }
    if (problems.length) throw new Error(problems.join('\n'))
  })

  const send = () => {
    if (!modelRef || running || busy || (!text.trim() && !files.length)) return
    void run(async () => {
      follow.current = true
      const target = chat ?? (await call('chats.create', { projectId: null, modelRef, adopt: true }))
      if (!chat) await onCreated(target)
      await call('chats.send', { chatId: target.id, text, attachmentIds: files.map((f) => f.id), modelRef })
      setText(''); setFiles([])
      await reload(target.id)
    })
  }

  const used = [...messages].reverse().find((m) => m.usage)?.usage
  const context = used?.context ?? (used?.input != null ? used.input + (used.cacheRead ?? 0) + (used.cacheWrite ?? 0) + (used.output ?? 0) : null)

  return (
    <main className={`chat${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false) }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); add(e.dataTransfer.files) }}>
      <header className="top">
        <h1>{chat?.title ?? 'New chat'}</h1>{project && <span className="tag">{project.name}</span>}
        <span className="hint total" title="Tokens in the last request and reply, and the most this model can take">{formatContext(context, model?.contextSize ?? null)}</span>
      </header>
      <div className="scroll" ref={scroll} tabIndex={-1} onScroll={(e) => { const s = e.currentTarget; follow.current = s.scrollHeight - s.scrollTop - s.clientHeight < 60 }}>
        {messages.length === 0
          ? <div className="welcome"><Mark />
              {models.length ? <h2>What are you working on?</h2> : <><h2>Connect your first model</h2><p>Zorqel works with models on your own device or network, and with cloud providers through your API key.</p><button type="button" className="primary" onClick={() => onOpenSettings()}>Open settings</button></>}
            </div>
          : <ol className="log" aria-label="Conversation">{messages.map((m) => <Entry key={m.id} message={m} running={running} speed={m.status === 'streaming' ? speed : null} onPreview={onPreview}
              onRetry={() => { follow.current = true; void run(async () => { if (!modelRef) throw new Error('Choose a model first.'); await call('chats.retry', { messageId: m.id, modelRef }); await reload(m.chatId) }) }}
              onEdit={async (value) => { if (!modelRef) throw new Error('Choose a model first.'); await call('chats.edit', { messageId: m.id, text: value, modelRef }); await reload(m.chatId) }}
              onVersion={(id) => void run(async () => { await call('chats.selectVersion', id); await reload(m.chatId) })} />)}</ol>}
      </div>
      <div className="composer-wrap">
        <ErrorText text={error} />
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send() }}>
          {files.length > 0 && <ul className="files">{files.map((f) => <li key={f.id}><Icon name="file" />{f.name} <span className="hint">{formatSize(f.size)}</span><button type="button" className="ghost" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((x) => x.id !== f.id))}><Icon name="close" /></button></li>)}</ul>}
          <textarea id="composer" ref={box} rows={1} aria-label="Message" placeholder={models.length ? 'Write a message' : 'Connect a model to start'} value={text} disabled={!models.length} onChange={(e) => { setText(e.target.value); setError(null) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && (settings.enterSends ? !e.shiftKey : e.ctrlKey)) { e.preventDefault(); send() } }}
            onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); add(e.clipboardData.files) } }} />
          <div className="bar">
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = '' }} />
            <button type="button" className="ghost" aria-label="Attach files" title="Attach text, code, PDF or images" disabled={!models.length} onClick={() => fileInput.current?.click()}><Icon name="clip" /></button>
            {models.length > 0 && <ModelOptions label="Model" models={models} connections={connections} value={modelRef ?? ''} onChange={(v) => { if (v) { setPicked(v); if (chat) void call('chats.update', { id: chat.id, modelRef: v }) } }} empty="Choose a model" />}
            <ToolMenu servers={servers} scope={chat?.id ?? 'new-chat'} place="chat" noTools={model?.tools === 'no'} onOpenSettings={() => onOpenSettings('Tools')} />
            <span className="grow" />
            {running ? <button type="button" className="primary round" aria-label="Stop" onClick={() => chat && void call('chats.stop', chat.id)}><Icon name="stop" /></button>
              : <button className="primary round" aria-label="Send" disabled={!modelRef || busy || (!text.trim() && !files.length)}><Icon name="send" /></button>}
          </div>
        </form>
      </div>
      <p className="sr" role="status">{running ? 'The model is replying' : messages.at(-1)?.status === 'complete' ? 'Reply finished' : ''}</p>
    </main>
  )
}

interface EntryProps { message: Message; running: boolean; speed: Speed | null; onPreview: Props['onPreview']; onRetry: () => void; onEdit: (text: string) => Promise<void>; onVersion: (id: string) => void }

const Entry = memo(function Entry({ message: m, running, speed, onPreview, onRetry, onEdit, onVersion }: EntryProps) {
  const [editing, setEditing] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const { busy, error, run } = useAction()
  const at = m.versions.indexOf(m.id)
  const user = m.role === 'user'
  return (
    <li className={`entry ${m.role}`}>
      <div className="margin">
        <strong>{user ? 'You' : m.modelLabel}</strong>
        <time dateTime={new Date(m.createdAt).toISOString()}>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
        {!user && m.status !== 'streaming' && <>
          {m.timing && <span title="Without the time spent waiting for you">took {formatTime(m.timing.ms)}</span>}
        </>}
      </div>
      <div className="body">
        {m.attachments.length > 0 && <ul className="files">{m.attachments.map((a) => <li key={a.id}>{a.kind === 'image' ? <Picture file={a} /> : <Icon name="file" />}{a.name} <span className="hint">{formatSize(a.size)}</span></li>)}</ul>}
        {m.reasoning && <details className="reasoning"><summary>{m.status === 'streaming' && !m.text ? 'Thinking…' : m.timing && m.timing.thinkingMs >= 100 ? `Thought for ${formatTime(m.timing.thinkingMs)}` : 'Reasoning'}</summary><div>{m.reasoning}</div></details>}
        {m.tools.map((t, i) => <Tool key={i} tool={t} />)}
        {editing !== null
          ? <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await onEdit(editing); setEditing(null) }) }}>
              <textarea aria-label="Edit message" autoFocus rows={Math.min(12, editing.split('\n').length + 1)} value={editing} onChange={(e) => setEditing(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null) }} />
              <ErrorText text={error} />
              <div className="row"><button className="primary" disabled={busy || !editing.trim()}>Send again</button><button type="button" onClick={() => setEditing(null)}>Cancel</button><span className="hint">The earlier version is kept.</span></div>
            </form>
          : user ? <div className="plain">{m.text}</div> : <Markdown text={m.text} onPreview={onPreview} />}
        {m.status === 'streaming' && <Live speed={speed} modelRef={m.modelRef} />}
        {m.status === 'stopped' && <p className="hint">Stopped before it finished.</p>}
        {m.error && <div className={m.error.code === 'cut_off' ? 'warn' : 'error'} role="alert">{m.error.message}{m.error.detail && <details><summary>Details</summary><code>{m.error.detail}</code></details>}</div>}
        {editing === null && m.status !== 'streaming' && (
          <div className="actions">
            {m.versions.length > 1 && <span className="versions"><button type="button" className="ghost" aria-label="Previous version" disabled={running || at === 0} onClick={() => onVersion(m.versions[at - 1]!)}><Icon name="left" /></button>{at + 1} of {m.versions.length}<button type="button" className="ghost" aria-label="Next version" disabled={running || at === m.versions.length - 1} onClick={() => onVersion(m.versions[at + 1]!)}><Icon name="right" /></button></span>}
            {m.text && <button type="button" className="ghost" onClick={() => void copy(m.text).then((ok) => { setCopied(ok); setTimeout(() => setCopied(false), 1500) })}>{copied ? 'Copied' : 'Copy'}</button>}
            {user ? <button type="button" className="ghost" disabled={running} onClick={() => setEditing(m.text)}>Edit</button> : <button type="button" className="ghost" disabled={running} onClick={onRetry}>Retry</button>}
          </div>
        )}
      </div>
    </li>
  )
}, (a, b) => a.message === b.message && a.running === b.running && a.speed === b.speed)

const TOOL_STATE: Record<ToolActivity['status'], string> = { waiting: 'waiting for your approval', running: 'running', done: 'done', failed: 'failed', denied: 'not allowed' }
const Tool = ({ tool: t }: { tool: ToolActivity }) => (
  <details className={`tool ${t.status}`}><summary><strong>{t.tool}</strong> {t.server} · {TOOL_STATE[t.status]}</summary><p className="label">Input</p><pre tabIndex={0}>{t.input}</pre>{t.output !== null && <><p className="label">Output</p><pre tabIndex={0}>{t.output}</pre></>}</details>
)

function Picture({ file }: { file: AttachmentInfo }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let url: string | null = null, gone = false
    void call('attachments.data', file.id).then((data) => { if (data && !gone) { url = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: file.mime })); setSrc(url) } })
    return () => { gone = true; if (url) URL.revokeObjectURL(url) }
  }, [file.id, file.mime])
  return src ? <img src={src} alt={file.name} /> : null
}
