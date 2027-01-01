import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AttachmentInfo, Chat, Connection, McpServer, Message, Model, Project, Settings, Speed, ToolActivity } from '../../shared/types'
import { call, formatContext, formatCount, formatSize, formatTime } from './api'
import { Act, Said } from './Actions'
import { AttachButton, AttachedFiles, useAttachments } from './Attach'
import { Markdown } from './markdown'
import { ModelOptions, pickable } from './Settings'
import { formatSpeed, Live, ToolMenu } from './Tools'
import { ErrorText, Icon, Mark, useAction } from './ui'
import { insertAt, VoiceButton } from './Voice'

interface Props {
  chat: Chat | null; project: Project | null; messages: Message[]; connections: Connection[]; models: Model[]; servers: McpServer[]; speed: Speed | null; settings: Settings; lastModel: string | null
  onOpenSettings: (tab?: 'Connections' | 'Tools') => void; onPreview: (kind: string, source: string) => void; onCreated: (chat: Chat) => Promise<void>; onOpen: (chat: Chat) => Promise<void>; reload: (chatId: string) => Promise<void>
}

export function ChatView({ chat, project, messages, connections, models, servers, speed, settings, lastModel, onOpenSettings, onPreview, onCreated, onOpen, reload }: Props) {
  const valid = (id: string | null | undefined) => (id && models.some((m) => m.id === id) ? id : null)
  const [picked, setPicked] = useState<string | null>(null)
  const modelRef = valid(picked) ?? valid(chat?.modelRef) ?? valid(settings.defaultModel) ?? valid(lastModel) ?? pickable(models, null)[0]?.id ?? models[0]?.id ?? null
  const model = models.find((m) => m.id === modelRef) ?? null
  const [text, setText] = useState('')
  const { busy, error, run, setError } = useAction()
  const attached = useAttachments(async (work) => { await run(work) }, (f) => (f.kind === 'image' && model?.images === 'no' ? `${model.name} cannot read images. Choose another model first.` : null), !models.length), { files } = attached
  const box = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const running = messages.at(-1)?.status === 'streaming'

  useLayoutEffect(() => { const s = scroll.current; if (s && follow.current) s.scrollTop = s.scrollHeight }, [messages])
  useLayoutEffect(() => { const b = box.current; if (b) { b.style.height = 'auto'; b.style.height = `${Math.min(b.scrollHeight, 260)}px` } }, [text])
  useEffect(() => { box.current?.focus() }, [])
  useEffect(() => { if (modelRef) void call('models.context', modelRef).catch(() => {}) }, [modelRef])

  const send = () => {
    if (!modelRef || running || busy || (!text.trim() && !files.length)) return
    void run(async () => {
      follow.current = true
      const target = chat ?? (await call('chats.create', { projectId: null, modelRef, adopt: true }))
      if (!chat) await onCreated(target)
      await call('chats.send', { chatId: target.id, text, attachmentIds: files.map((f) => f.id), modelRef })
      setText(''); attached.clear()
      await reload(target.id)
    })
  }

  const quote = (t: string) => { setText((old) => (old.trim() ? `${old.trimEnd()}\n\n${t}` : t)); setTimeout(() => { const b = box.current; if (b) { b.focus(); b.selectionStart = b.selectionEnd = b.value.length } }) }

  const used = [...messages].reverse().find((m) => m.usage)?.usage
  const context = used?.context ?? (used?.input != null ? used.input + (used.cacheRead ?? 0) + (used.cacheWrite ?? 0) + (used.output ?? 0) : null)

  return (
    <main className={`chat${attached.dragging ? ' dragging' : ''}`} {...attached.drop}>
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
              onVersion={(id) => void run(async () => { await call('chats.selectVersion', id); await reload(m.chatId) })}
              onQuote={quote} onFork={() => void run(async () => onOpen(await call('chats.fork', m.id)))} />)}</ol>}
      </div>
      <div className="composer-wrap">
        <ErrorText text={error} />
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send() }}>
          <AttachedFiles of={attached} />
          <textarea id="composer" ref={box} rows={1} aria-label="Message" placeholder={models.length ? 'Write a message' : 'Connect a model to start'} value={text} disabled={!models.length} onChange={(e) => { setText(e.target.value); setError(null) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && (settings.enterSends ? !e.shiftKey : e.ctrlKey)) { e.preventDefault(); send() } }}
            onPaste={attached.paste} />
          <div className="bar">
            <AttachButton of={attached} disabled={!models.length} />
            <VoiceButton disabled={!models.length} onError={setError} onText={(t) => insertAt(box, t, setText)} />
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

interface EntryProps { message: Message; running: boolean; speed: Speed | null; onPreview: Props['onPreview']; onRetry: () => void; onEdit: (text: string) => Promise<void>; onVersion: (id: string) => void; onQuote: (text: string) => void; onFork: () => void }

const Entry = memo(function Entry({ message: m, running, speed, onPreview, onRetry, onEdit, onVersion, onQuote, onFork }: EntryProps) {
  const [editing, setEditing] = useState<string | null>(null)
  const { busy, error, run } = useAction()
  const at = m.versions.indexOf(m.id)
  const user = m.role === 'user'
  const versions = m.versions.length > 1 && <span className="versions"><button type="button" className="ghost" aria-label="Previous version" disabled={running || at === 0} onClick={() => onVersion(m.versions[at - 1]!)}><Icon name="left" /></button>{at + 1} of {m.versions.length}<button type="button" className="ghost" aria-label="Next version" disabled={running || at === m.versions.length - 1} onClick={() => onVersion(m.versions[at + 1]!)}><Icon name="right" /></button></span>
  return (
    <li className={`entry ${m.role}`}>
      <div className="margin">
        <strong>{user ? 'You' : m.modelLabel}</strong>
        <time dateTime={new Date(m.createdAt).toISOString()}>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
        {!user && m.status !== 'streaming' && m.timing && <span title="Without the time spent waiting for you">took {formatTime(m.timing.ms)}</span>}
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
          : (m.text || m.status !== 'streaming') && <Said text={m.text} off={!m.text || m.status === 'streaming'} onQuote={onQuote}
              always={versions}
              first={user ? <Act icon="edit" name="Edit" disabled={running} onClick={() => setEditing(m.text)} /> : <Act icon="retry" name="Retry" hint="Answer again. This version is kept." disabled={running} onClick={onRetry} />}
              more={!user && <Act icon="branch" name="Continue in a new chat" hint="Continue in a new chat from here. This one stays as it is." disabled={running} onClick={onFork} />}
              facts={[...(user ? [] : [m.usage?.output ? `${formatCount(m.usage.output)} tokens` : null, m.timing?.perSecond ? formatSpeed(m.timing.perSecond) : null]), new Date(m.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })]}>
              {user ? <div className="plain">{m.text}</div> : <Markdown text={m.text} onPreview={onPreview} />}
            </Said>}
        {m.status === 'streaming' && <Live speed={speed} modelRef={m.modelRef} />}
        {m.status === 'stopped' && <p className="hint">Stopped before it finished.</p>}
        {m.error && <div className={m.error.code === 'cut_off' ? 'warn' : 'error'} role="alert">{m.error.message}{m.error.detail && <details><summary>Details</summary><code>{m.error.detail}</code></details>}</div>}
        {/* Without a text there is nothing to point at, so these stay in sight. */}
        {editing === null && !m.text && m.status !== 'streaming' && <div className="actions">{versions}{user ? <Act icon="edit" name="Edit" disabled={running} onClick={() => setEditing(m.text)} /> : <Act icon="retry" name="Retry" disabled={running} onClick={onRetry} />}</div>}
      </div>
    </li>
  )
}, (a, b) => a.message === b.message && a.running === b.running && a.speed === b.speed)

const TOOL_STATE: Record<ToolActivity['status'], string> = { waiting: 'waiting for your approval', running: 'running', done: 'done', failed: 'failed', denied: 'not allowed' }
const Tool = ({ tool: t }: { tool: ToolActivity }) => (
  <details className={`tool ${t.status}`}><summary><strong>{t.tool}</strong> {t.server} · {TOOL_STATE[t.status]}</summary><p className="label">Input</p><pre tabIndex={0}>{t.input}</pre>{t.output !== null && <><p className="label">Output</p><pre tabIndex={0}>{t.output}</pre></>}</details>
)

export function Picture({ file }: { file: AttachmentInfo }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let url: string | null = null, gone = false
    void call('attachments.data', file.id).then((data) => { if (data && !gone) { url = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: file.mime })); setSrc(url) } })
    return () => { gone = true; if (url) URL.revokeObjectURL(url) }
  }, [file.id, file.mime])
  return src ? <img src={src} alt={file.name} /> : null
}
