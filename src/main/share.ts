import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { isLocalAddress } from '../shared/network'
import { BUILT_IN, type Model, type ShareNetwork, type ShareState } from '../shared/types'
import type { Connections } from './connections'
import type { Db } from './db'
import type { Gateway } from './gateway'
import { ModelError } from './providers/common'
import type { Vault } from './vault'

const KEY = 'share:key'
const FIRST_PORT = 8484
const MAX_BODY = 32_000_000
/** The engine answers one after the other, so more would only wait. */
const MAX_REQUESTS = 4

interface Saved { on: boolean; network: string | null; port: number; keepAwake: boolean }
export interface ShareOptions {
  networks?: () => ShareNetwork[]
  /** Starting with Windows. Left out where it cannot be set. */
  autostart?: { get(): boolean; set(on: boolean): void }
  /** Keeps the PC awake or lets it sleep again. */
  awake?: (on: boolean) => void
  /** How often it looks whether the address changed. */
  watchMs?: number
  /** The first wait after a wrong key. */
  slowMs?: number
  /** How often a device that waits for the first word hears that the connection still works. */
  aliveMs?: number
}

/** The networks of this PC that other devices of the user may be in. An address that is reachable from the internet is never offered. */
export function readNetworks(all = networkInterfaces()): ShareNetwork[] {
  return Object.entries(all).flatMap(([name, list]) => (list ?? []).flatMap((a) => {
    const encrypted = /tailscale/i.test(name)
    if (a.family !== 'IPv4' || a.internal || !isLocalAddress(`http://${a.address}`) || a.address.startsWith('169.254.')) return []
    // Outside of Tailscale, these addresses belong to an internet provider.
    if (/^100\./.test(a.address) && !encrypted) return []
    return [{ id: name, address: a.address, encrypted }]
  })).filter((n, i, list) => list.findIndex((x) => x.id === n.id) === i)
}

/**
 * The one server of Zorqel that other devices can reach, only when the user turned it on. The engine itself stays on 127.0.0.1.
 * It knows four requests: the list with the one model, what the model can do, how it is doing, and a chat. Everything else is refused.
 */
export class Share {
  onChange: (state: ShareState) => void = () => {}
  private saved: Saved
  private server: Server | null = null
  private status: ShareState['status'] = 'off'
  private text = ''
  private address: string | null = null
  private hash: Buffer | null = null
  private devices = new Map<string, { active: number; last: number }>()
  private wrong = new Map<string, { count: number; until: number }>()
  private waiting = 0
  private active = 0
  private timer: NodeJS.Timeout
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(private db: Db, private vault: Vault, private connections: Connections, private gateway: Gateway, private options: ShareOptions = {}) {
    const row = db.get("SELECT value FROM settings WHERE key = 'share'")
    this.saved = { on: false, network: null, port: FIRST_PORT, keepAwake: false, ...(row ? JSON.parse(row.value) : {}) }
    this.timer = setInterval(() => void this.look(), options.watchMs ?? 10_000)
    this.timer.unref()
  }

  isOn(): boolean { return this.saved.on }
  state(): ShareState {
    const { network, port, keepAwake, on } = this.saved
    return {
      on, status: this.status, text: this.text, networks: this.networks(), network, port, keepAwake, address: this.address && `http://${this.address}:${port}/v1`,
      startWithWindows: this.options.autostart?.get() ?? null,
      devices: [...this.devices].map(([address, d]) => ({ address, ...d })).sort((a, b) => b.last - a.last)
    }
  }
  private networks(): ShareNetwork[] { return (this.options.networks ?? readNetworks)() }
  private model(): Model | undefined { return this.connections.models().find((m) => m.connectionId === BUILT_IN) }
  private changed(): void { if (!this.closed) { this.options.awake?.(this.status === 'on' && this.saved.keepAwake); this.onChange(this.state()) } }
  private set(status: ShareState['status'], text = ''): void { this.status = status; this.text = text; this.changed() }
  private write(part: Partial<Saved>): void {
    Object.assign(this.saved, part)
    this.db.run("INSERT OR REPLACE INTO settings VALUES ('share', ?)", JSON.stringify(this.saved))
  }
  /** Opening and closing happen one after the other. */
  private then<T>(run: () => Promise<T>): Promise<T> { const next = this.queue.then(run); this.queue = next.catch(() => {}); return next }

  // ---- what the user does ----

  /** After Zorqel was started. */
  begin(): Promise<void> { return this.then(async () => { if (this.saved.on) await this.open() }) }
  turnOn(network: string): Promise<void> {
    return this.then(async () => {
      if (!this.model()) throw new Error('Install the model on this PC first.')
      if (!this.networks().some((n) => n.id === network)) throw new Error('This network is not connected now.')
      if (!this.vault.has(KEY)) await this.vault.set(KEY, makeKey())
      await this.shut()
      this.write({ on: true, network })
      await this.open()
    })
  }
  turnOff(): Promise<void> { return this.then(async () => { this.write({ on: false }); await this.shut(); this.devices.clear(); this.set('off') }) }
  /** Only for the user's own window. */
  async key(): Promise<string> { const key = await this.vault.get(KEY); if (!key) throw new Error('There is no key yet. Turn on sharing first.'); return key }
  /** A random one, or the user's own. Devices with the old key are cut off at once. */
  newKey(own?: string): Promise<void> {
    return this.then(async () => {
      if (own !== undefined) checkKey(own)
      await this.vault.set(KEY, own ?? makeKey())
      await this.shut()
      this.devices.clear()
      if (this.saved.on) await this.open()
    })
  }
  /** The port that the user wants. When it is not free, the page says so. */
  setPort(port: number): Promise<void> {
    return this.then(async () => {
      if (port === this.saved.port && this.status !== 'failed') return
      await this.shut()
      this.write({ port })
      if (this.saved.on) await this.open()
      else this.changed()
    })
  }
  /** Looks for a port that no other program uses. */
  otherPort(): Promise<void> {
    return this.then(async () => {
      await this.shut()
      for (let i = 0; i < 20; i++) {
        this.write({ port: this.saved.port >= 65_535 ? FIRST_PORT : this.saved.port + 1 })
        await this.open()
        if (this.status !== 'failed') return
      }
    })
  }
  choose(p: { keepAwake?: boolean | undefined; startWithWindows?: boolean | undefined }): void {
    if (p.keepAwake !== undefined) this.write({ keepAwake: p.keepAwake })
    if (p.startWithWindows !== undefined) this.options.autostart?.set(p.startWithWindows)
    this.changed()
  }
  async dispose(): Promise<void> { clearInterval(this.timer); this.closed = true; this.options.awake?.(false); await this.then(() => this.shut()) }

  // ---- the server ----

  private async open(): Promise<void> {
    if (this.closed) return
    const network = this.networks().find((n) => n.id === this.saved.network)
    if (!network) { this.address = null; this.set('waiting', `The network "${this.saved.network}" is not connected now. Sharing goes on when it is back.`); return }
    let server: Server
    try {
      this.hash = digest(await this.key())
      server = createServer({ requestTimeout: 120_000, headersTimeout: 15_000, maxHeaderSize: 16_384 }, (q, r) => void this.handle(q, r).catch(() => r.destroy()))
      server.maxConnections = 64
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(this.saved.port, network.address, resolve) })
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException
      this.address = null
      this.set('failed', code === 'EADDRINUSE' || code === 'EACCES' ? `Port ${this.saved.port} is used by another program.` : code ? 'The network could not be used. Try again.' : message)
      return
    }
    server.on('error', () => {})
    this.server = server
    this.address = network.address
    this.set('on')
  }
  private async shut(): Promise<void> {
    const { server } = this
    this.server = null
    this.address = null
    this.hash = null
    for (const d of this.devices.values()) d.active = 0
    if (server) await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections() })
  }
  /** The home network can give this PC another address at any time. */
  private look(): Promise<void> {
    return this.then(async () => {
      if (!this.saved.on || this.closed || this.status === 'failed') return
      const now = this.networks().find((n) => n.id === this.saved.network)?.address ?? null
      if (now === this.address) return
      const before = this.address
      await this.shut()
      await this.open()
      if (this.address && before) this.set(this.status, 'The address of this PC changed. Enter the new one on your other devices.')
    })
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const from = req.socket.remoteAddress ?? '', page = (req.url ?? '').split('?')[0], what = `${req.method} ${page}`
    const json = (status: number, value: object, headers: Record<string, string> = {}) => { if (!res.destroyed && !res.headersSent) res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }).end(JSON.stringify(value)) }
    // The rest of a refused request is not read.
    const refuse = (status: number, message: string, headers: Record<string, string> = {}) => json(status, { error: { message, type: status === 401 ? 'authentication_error' : 'invalid_request_error', code: status } }, { connection: 'close', ...headers })

    const given = /^Bearer (.{1,200})$/.exec(req.headers.authorization ?? '')?.[1]
    if (!given || !this.hash || !timingSafeEqual(digest(given), this.hash)) {
      if (!await this.slow(from)) { req.socket.destroy(); return }
      return refuse(401, 'The key is wrong or missing.')
    }
    this.wrong.delete(from)
    const model = this.model()
    if (!model) return refuse(503, 'No model is installed on that PC.')
    if (what === 'GET /v1/models') { this.seen(from); return json(200, { object: 'list', data: [{ id: model.modelId, object: 'model', owned_by: 'zorqel', ...(model.contextSize ? { context_length: model.contextSize } : {}), capabilities: Object.fromEntries((['tools', 'images', 'reasoning'] as const).filter((k) => model[k] !== 'unknown').map((k) => [{ tools: 'function_calling', images: 'vision', reasoning: 'reasoning' }[k], model[k] === 'yes'])) }] }) }
    // Another Zorqel reads the real context here, and that it can limit the thinking. This is Zorqel's own answer, not the engine's.
    if (what === 'GET /props') { this.seen(from); return json(200, { build_info: 'Strata, shared by Zorqel', model_alias: model.modelId, total_slots: 1, default_generation_settings: model.contextSize ? { n_ctx: model.contextSize } : {} }) }
    // Also while the model is not loaded, and without loading it.
    if (what === 'GET /v1/monitor' && this.connections.builtIn) { this.seen(from); return json(200, await this.connections.builtIn.monitor()) }
    if (what !== 'POST /v1/chat/completions') return refuse(404, 'This is not shared.')
    if (this.active >= MAX_REQUESTS) return refuse(429, 'Too many requests are waiting. Try again later.', { 'retry-after': '10' })
    if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) return refuse(413, 'The request is too large.')

    this.active++
    this.seen(from, 1)
    const stop = new AbortController()
    res.on('close', () => stop.abort())
    let done = () => {}, alive: NodeJS.Timeout | undefined, begun = false
    const head = () => { if (!res.headersSent) res.writeHead(200, { 'content-type': streaming ? 'text/event-stream' : 'application/json', 'cache-control': 'no-store, no-transform', 'x-content-type-options': 'nosniff' }) }
    // After a sign of life the status is already sent, so the error goes the way of an answer.
    const fail = (status: number, message: string) => { if (res.headersSent) res.end(`data: ${JSON.stringify({ error: { message, code: status } })}\n\n`); else refuse(status, message) }
    let streaming = false
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const c of req) { if ((size += c.length) > MAX_BODY) return refuse(413, 'The request is too large.'); chunks.push(c) }
      let body: Record<string, unknown>
      try { body = allowed(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (e) { return refuse(400, e instanceof Refused ? e.message : 'The request could not be read.') }
      streaming = body.stream === true
      // Loading the model and reading a long text take minutes, and a tunnel in between gives up when it hears nothing for about 2.
      if (streaming) alive = setInterval(() => { head(); res.write(': waiting\n\n') }, this.options.aliveMs ?? 15_000)
      const answer = await this.gateway.pass(model.id, body, stop.signal)
      done = answer.done
      const { response } = answer
      if (!response.ok || !response.body) {
        const said = await response.text().catch(() => '')
        // What was wrong with the request helps the other device. Anything else could tell about this PC.
        return fail([400, 413, 422, 429].includes(response.status) ? response.status : 502, [400, 413, 422].includes(response.status) ? reason(said) : 'The model could not answer.')
      }
      head()
      await pipeline(Readable.fromWeb(response.body as never), async function* (source: AsyncIterable<Buffer>) { for await (const c of source) { clearInterval(alive); begun = true; yield c } }, res)
    } catch (e) {
      if (stop.signal.aborted || begun) { res.destroy(); return }
      fail(e instanceof ModelError && e.code === 'offline' ? 503 : 502, e instanceof ModelError && e.code === 'offline' ? 'The model is not running on that PC.' : 'The model could not answer.')
    } finally { clearInterval(alive); done(); this.active--; this.seen(from, -1) }
  }

  /** Each wrong key makes the next answer slower. False: too many are waiting already. The right key never waits. */
  private async slow(from: string): Promise<boolean> {
    if (this.waiting >= 20) return false
    const now = Date.now(), old = this.wrong.get(from), count = old && old.until > now ? old.count + 1 : 1
    if (this.wrong.size > 500) this.wrong.clear()
    this.wrong.set(from, { count, until: now + 600_000 })
    this.waiting++
    try { await new Promise((r) => setTimeout(r, Math.min(5000, (this.options.slowMs ?? 250) * 2 ** Math.min(count - 1, 10)))) } finally { this.waiting-- }
    return true
  }

  private seen(address: string, active = 0): void {
    // It was cut off by a new key or because sharing was turned off.
    if (!this.server || (active < 0 && !this.devices.has(address))) return
    const d = this.devices.get(address) ?? { active: 0, last: 0 }
    this.devices.set(address, { active: Math.max(0, d.active + active), last: Date.now() })
    if (this.devices.size > 50) { const idle = [...this.devices].filter(([, x]) => !x.active).sort((a, b) => a[1].last - b[1].last)[0]; if (idle) this.devices.delete(idle[0]) }
    this.changed()
  }
}

const makeKey = (): string => `zorqel-${randomBytes(32).toString('base64url')}`
/** Everyone in the network can try keys, so an own one must not be easy to guess. */
function checkKey(key: string): void {
  if (key.length < 16) throw new Error('Your key is too short. Use at least 16 characters.')
  if (key.length > 200) throw new Error('Your key is too long. Use at most 200 characters.')
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error('Your key can have letters without accents, digits and signs such as - or _, but no spaces.')
  if (new Set(key).size < 8) throw new Error('Your key is too easy to guess. Use at least 8 different characters.')
}
const digest = (text: string): Buffer => createHash('sha256').update(text).digest()
const reason = (text: string): string => { try { const m = JSON.parse(text).error?.message; return typeof m === 'string' && !/[a-z]:\\/i.test(m) ? m.slice(0, 500) : 'The model did not accept this request.' } catch { return 'The model did not accept this request.' } }

class Refused extends Error {}
const FIELDS = ['temperature', 'top_p', 'top_k', 'min_p', 'presence_penalty', 'frequency_penalty', 'repeat_penalty', 'seed', 'stop', 'max_tokens', 'max_completion_tokens', 'response_format', 'reasoning_effort', 'reasoning_budget_tokens', 'tool_choice', 'parallel_tool_calls', 'stream_options']
const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Builds a new request from the parts that a chat needs. So nothing can reach the engine's own tools, web search or files. */
export function allowed(b: unknown): Record<string, unknown> {
  if (!isObject(b) || !Array.isArray(b.messages) || !b.messages.length) throw new Refused('The request has no messages.')
  const out: Record<string, unknown> = { stream: b.stream === true }
  for (const f of FIELDS) if (b[f] !== undefined && b[f] !== null) out[f] = b[f]
  out.messages = b.messages.map((m: unknown) => {
    if (!isObject(m) || typeof m.role !== 'string') throw new Refused('A message in the request is not valid.')
    const n: Record<string, unknown> = { role: m.role, content: content(m.content) }
    for (const f of ['name', 'tool_call_id', 'reasoning_content']) if (typeof m[f] === 'string') n[f] = m[f]
    if (Array.isArray(m.tool_calls)) n.tool_calls = m.tool_calls.map((c: any) => ({ id: String(c?.id ?? ''), type: 'function', function: { name: String(c?.function?.name ?? ''), arguments: typeof c?.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c?.function?.arguments ?? {}) } }))
    return n
  })
  if (Array.isArray(b.tools) && b.tools.length) out.tools = b.tools.map((t: any) => {
    // The other device runs these itself. A kind that a server would run is not shared.
    if (t?.type !== 'function' || !isObject(t.function) || typeof t.function.name !== 'string') throw new Refused('Only tools of the type "function" are shared.')
    return { type: 'function', function: { name: t.function.name, ...(typeof t.function.description === 'string' ? { description: t.function.description } : {}), parameters: isObject(t.function.parameters) ? t.function.parameters : { type: 'object' } } }
  })
  if (isObject(b.chat_template_kwargs)) {
    const k = b.chat_template_kwargs, template = { ...(typeof k.enable_thinking === 'boolean' ? { enable_thinking: k.enable_thinking } : {}), ...(typeof k.preserve_thinking === 'boolean' ? { preserve_thinking: k.preserve_thinking } : {}), ...(typeof k.reasoning_effort === 'string' ? { reasoning_effort: k.reasoning_effort } : {}) }
    if (Object.keys(template).length) out.chat_template_kwargs = template
  }
  return out
}
function content(c: unknown): unknown {
  if (c === undefined || c === null || typeof c === 'string') return c ?? null
  if (!Array.isArray(c)) throw new Refused('A message in the request is not valid.')
  return c.map((p) => {
    if (p?.type === 'text' && typeof p.text === 'string') return { type: 'text', text: p.text }
    const url = p?.type === 'image_url' ? (typeof p.image_url === 'string' ? p.image_url : p.image_url?.url) : null
    // An address would make this PC load it.
    if (typeof url === 'string' && /^data:image\/[a-z+.-]+;base64,/i.test(url)) return { type: 'image_url', image_url: { url } }
    throw new Refused('Only text, and pictures that are inside the request, are shared.')
  })
}
