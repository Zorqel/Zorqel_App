import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ErrorInfo } from '../../shared/types'
import type { GatewayEvent, GatewayRequest } from '../gateway'
import { explain, ModelError, type ImagePart, type Turn } from '../providers/common'
import type { ToolSpec } from '../providers/common'
import type { CallResult } from './calls'
import { removeSecrets } from './redact'

/** What one running task may do with models. Asked again for every call, so a changed setting takes effect at once. */
export interface CallRights { modelRef: string; cloud: boolean; anthropic: boolean; signal: AbortSignal; done(result: CallResult): void; failed(error: ModelError): void
  /** The reply was cut off, or a tool call in it is not complete. Nothing of it reaches the engine. */
  broken?(what: { limit: boolean; tools: string[] }): void
  onRead?: GatewayRequest['onRead']
  /** Gets a way to end the thinking of the running reply, when the server has one. */
  control?: GatewayRequest['control']
  /** For a server that takes the limit for thinking only at the start. */
  thinkTokens?: number
  /** The tool calls of one reply, before the engine gets them. */
  batch?(ids: string[]): void
  /** Applies spending limits. Throws when the call may not be made. */
  prepare?(request: GatewayRequest): GatewayRequest
  /** Called with the newest tool result before each call, so notes can be added to it. */
  attach?(callId: string): Promise<void>
  /** What was added to a tool result. */
  note?(callId: string): string | undefined
  /** Pictures that belong to a tool result. Empty for a model that cannot see. */
  pictures?(callId: string): ImagePart[]
  /** Pictures that the user attached to a message, which names them. */
  attached?(text: string): ImagePart[]
  /** Tools from the user's tool servers. The engine knows only USE_TOOL, which stands for all of them. */
  tools?: ToolSpec[]
  /** Called for each piece the model writes, with null when a request goes out. */
  progress?(event: Exclude<GatewayEvent, { type: 'done' }> | null): void
  /** The user wants the model to see its reasoning from earlier replies. */
  keepReasoning?: boolean
  /** Tools the model should not see now. */
  hidden?: string[] }
type Stream = (request: GatewayRequest, signal: AbortSignal) => AsyncGenerator<GatewayEvent>

export const USE_TOOL = 'use_tool'
/** The name of Zorqel's command tool inside the engine. The engine's own "shell" is always refused there, so ours needs another name. The model knows ours as "shell". */
export const COMMAND = 'command'
const forEngine = (name: string): string => (name === 'shell' ? COMMAND : name)
const forModel = (name: string): string => (name === COMMAND ? 'shell' : name)
/** Begins the reason for a refused step that the engine ended together with another one. The engine gives it the wrong reason, so this one takes its place. */
export const NOT_RUN = '[Not run] '
const withNote = (said: string, note: string): string => (note.startsWith(NOT_RUN) ? note : [said || '(no output)', note].filter(Boolean).join('\n\n'))
const RETRYABLE: ErrorInfo['code'][] = ['rate_limit', 'server', 'offline', 'dropped']
const MAX_RETRIES = 3

/** The only model address the coding engine knows. It passes every call to the gateway, which holds the keys. */
export class ModelEndpoint {
  private server: Server | null = null
  private token = randomBytes(32).toString('hex')
  private failures = new Map<string, number>()
  /** The provider's own form of each reply, by tool call, so signatures go back unchanged. */
  private wires = new Map<string, unknown>()

  /** `rights` returns null for a session that is not running, and throws when a rule forbids the call. */
  constructor(private stream: Stream, private rights: (session: string) => CallRights | null) {}

  async start(): Promise<{ url: string; token: string }> {
    if (!this.server) {
      const server = createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()))
      server.requestTimeout = 0
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
      this.server = server
    }
    return { url: `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`, token: this.token }
  }

  stop(): void { this.server?.closeAllConnections(); this.server?.close(); this.server = null }
  forget(session: string): void { this.failures.delete(session); if (this.wires.size > 5000) this.wires.clear() }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const fail = (status: number, message: string, code?: string, headers: Record<string, string> = {}) => { if (!res.destroyed) res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify({ error: { message, ...(code ? { code } : {}) } })) }
    const given = Buffer.from(req.headers.authorization ?? ''), wanted = Buffer.from(`Bearer ${this.token}`)
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) { req.resume(); return fail(401, 'Not allowed.') }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { req.resume(); return fail(404, 'Not found.') }
    const session = String(req.headers['x-session-id'] ?? '')
    const chunks: Buffer[] = []
    let size = 0
    for await (const c of req) { if ((size += c.length) > 64_000_000) return fail(400, 'The request is too large.'); chunks.push(c) }
    let rights: CallRights | null, request: GatewayRequest
    try {
      rights = this.rights(session)
      if (!rights) return fail(400, 'This task is not running.')
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!body.stream) return fail(400, 'Only streaming calls are supported.')
      const last = body.messages.at(-1)
      if (last?.role === 'tool') await rights.attach?.(last.tool_call_id)
      request = this.convert(body, rights)
    } catch (error) { return fail(400, (error as Error).message) }

    const closed = new AbortController()
    res.on('close', () => closed.abort())
    const signal = AbortSignal.any([closed.signal, rights.signal])
    const began = Date.now()
    let received = 0
    try { request = rights.prepare?.(request) ?? request } catch (e) { rights.failed(e as ModelError); return fail(400, (e as Error).message) }
    const send = (delta: object, finish: string | null = null) => {
      if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      res.write(`data: ${JSON.stringify({ id: 'zorqel', object: 'chat.completion.chunk', created: Math.floor(began / 1000), model: 'main', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    }
    let said = false
    const served = new Set(rights.tools?.map((t) => t.name))
    rights.progress?.(null)
    try {
      for await (const e of this.stream(request, signal)) {
        if (e.type !== 'done') { received += Buffer.byteLength(e.text); rights.progress?.(e) }
        if (e.type === 'text') { said ||= !!e.text.trim(); send({ content: e.text }) }
        else if (e.type === 'reasoning') send({ reasoning_content: e.text })
        else if (e.type === 'done') {
          // Some local servers reuse short ids, which would mix up results.
          const half = e.calls.filter((c) => !complete(c.args)).map((c) => c.name), broken = e.cutOff || half.length > 0
          if (broken) rights.broken?.({ limit: e.cutOff, tools: e.cut ?? half })
          // The engine asks again by itself when a reply is empty, and nobody would notice what happened.
          if (broken && !said) send({ content: e.cutOff ? '[Cut off by the output limit]' : '[Broken tool call, not run]' })
          const calls = (broken ? [] : e.calls).map((c) => ({ ...c, id: c.id.length < 16 || this.wires.has(c.id) ? `${c.id}_${randomBytes(6).toString('hex')}` : c.id }))
          if (calls.length) { const wire = rename(e.wire, e.calls.map((c, i) => [c.id, calls[i]!.id])); for (const c of calls) this.wires.set(c.id, wire) }
          if (calls.length) rights.batch?.(calls.map((c) => c.id))
          calls.forEach((c, index) => send({ tool_calls: [{ index, id: c.id, type: 'function', function: served.has(c.name) ? { name: USE_TOOL, arguments: JSON.stringify({ name: c.name, input: c.args }) } : { name: forEngine(c.name), arguments: c.args } }] }))
          send({}, calls.length ? 'tool_calls' : 'stop')
          const { input, output, cacheRead = 0, cacheWrite = 0 } = e.usage
          if (input !== null && output !== null) res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: input + cacheRead + cacheWrite, completion_tokens: output, total_tokens: input + cacheRead + cacheWrite + output, prompt_tokens_details: { cached_tokens: cacheRead } } })}\n\n`)
          res.end('data: [DONE]\n\n')
          this.failures.delete(session)
          rights.done({ usage: e.usage, ms: Date.now() - began, outcome: 'ok', received })
          return
        }
      }
      rights.done({ usage: null, ms: Date.now() - began, outcome: 'stopped', received })
      res.destroy()
    } catch (e) {
      const error = e instanceof ModelError ? e : new ModelError('internal', 'Something went wrong inside Zorqel.', (e as Error).message)
      rights.done({ usage: null, ms: Date.now() - began, outcome: error.code, received, detail: explain(error) })
      if (signal.aborted) { res.destroy(); return }
      rights.failed(error)
      const count = (this.failures.get(session) ?? 0) + 1
      this.failures.set(session, count)
      const retry = RETRYABLE.includes(error.code) && count <= MAX_RETRIES
      if (res.headersSent) { if (retry) res.destroy(); else res.end(`data: ${JSON.stringify({ error: { message: error.message, code: 400, type: 'invalid_request_error' } })}\n\n`) }
      else fail(retry ? (error.code === 'rate_limit' ? 429 : 503) : 400, error.message, error.code === 'context' ? 'context_length_exceeded' : undefined)
    }
  }

  /** Turns the engine's request into Zorqel's own form, so every provider works as the main model. */
  private convert(body: any, rights: CallRights): GatewayRequest {
    const safe = (text: string) => (rights.cloud ? removeSecrets(text) : text)
    const text = (content: any): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((c) => c.type === 'text').map((c) => c.text).join('\n') : '')
    const images = (content: any): ImagePart[] => (Array.isArray(content) ? content : []).flatMap((c) => { const m = /^data:([^;]+);base64,(.+)$/s.exec(c.image_url?.url ?? ''); return m ? [{ mime: m[1]!, base64: m[2]! }] : [] })
    const system: string[] = [], turns: Turn[] = []
    const names = new Map<string, string>()
    const shown: ImagePart[] = []
    const lastUser = body.messages.findLastIndex((m: any) => m.role === 'user')
    body.messages.forEach((m: any, i: number) => {
      const said = safe(text(m.content))
      if (m.role === 'system' || m.role === 'developer') { if (turns.length) turns.push({ role: 'user', text: said, images: [] }); else system.push(said) }
      else if (m.role === 'user') { const pictures = [...images(m.content), ...(rights.attached?.(text(m.content)) ?? [])]; if (said.trim() || pictures.length) turns.push({ role: 'user', text: said || 'See the image.', images: pictures }) }
      else if (m.role === 'assistant') {
        const calls = (m.tool_calls ?? []).map((c: any) => ({ id: c.id, ...real(c.function.name, valid(c.function.arguments)) }))
        for (const c of calls) names.set(c.id, c.name)
        let wire = calls.length ? this.wires.get(calls[0].id) : undefined
        // Claude ties reasoning to the exact conversation, so reasoning from before the last user message is left out, which is allowed.
        if (wire && rights.anthropic && i < lastUser) wire = (wire as { type: string }[]).filter((b) => !/thinking/.test(b.type))
        if (said.trim() || calls.length) turns.push({ role: 'assistant', text: said, calls, ...(wire ? { wire } : {}), ...(!wire && rights.keepReasoning && typeof m.reasoning_content === 'string' && m.reasoning_content ? { reasoning: safe(m.reasoning_content) } : {}) })
      } else if (m.role === 'tool') {
        const result = { id: m.tool_call_id, name: names.get(m.tool_call_id) ?? '', text: withNote(said, safe(rights.note?.(m.tool_call_id) ?? '')), failed: false }
        const last = turns.at(-1)
        if (last?.role === 'tool') last.results.push(result); else turns.push({ role: 'tool', results: [result] })
        shown.push(...(rights.pictures?.(m.tool_call_id) ?? []))
        // Not every provider takes pictures in a tool result, so they follow after all results of the same reply.
        if (body.messages[i + 1]?.role !== 'tool' && shown.length) turns.push({ role: 'user', text: 'Pictures from the test, in this order.', images: shown.splice(0) })
      }
    })
    const limit = Number(body.max_completion_tokens ?? body.max_tokens)
    const offered: any[] = body.tools ?? []
    return {
      ...(rights.control ? { control: rights.control } : {}), ...(rights.onRead ? { onRead: rights.onRead } : {}), ...(rights.thinkTokens ? { thinkTokens: rights.thinkTokens } : {}), modelRef: rights.modelRef, system: system.join('\n\n'), turns,
      tools: [
        ...offered.filter((t) => t.function.name !== USE_TOOL && !rights.hidden?.includes(t.function.name)).map((t) => ({ name: forModel(t.function.name), description: t.function.description ?? '', schema: t.function.parameters ?? { type: 'object' } })),
        ...(offered.some((t) => t.function.name === USE_TOOL) ? (rights.tools ?? []).map(({ name, description, schema }) => ({ name, description, schema })) : [])
      ],
      ...(limit > 0 ? { maxTokens: limit } : {})
    }
  }
}

/** Half a tool call must never run, also when the server says that the reply is complete. */
const complete = (args: string): boolean => { try { const v = JSON.parse(args); return !!v && typeof v === 'object' && !Array.isArray(v) } catch { return false } }

function valid(args: unknown): string { try { const v = JSON.parse(String(args)); return v && typeof v === 'object' ? String(args) : '{}' } catch { return '{}' } }

/** Gives the model back the tool name it used. */
function real(name: string, args: string): { name: string; args: string } {
  if (name !== USE_TOOL) return { name: forModel(name), args }
  const v = JSON.parse(args)
  return typeof v.name === 'string' ? { name: v.name, args: valid(v.input) } : { name, args }
}

function rename(wire: unknown, ids: [string, string][]): unknown {
  if (ids.every(([a, b]) => a === b)) return wire
  const next = structuredClone(wire) as any
  const blocks: any[] = Array.isArray(next) ? next.filter((b) => b.type === 'tool_use' || b.type === 'function_call') : next?.tool_calls ?? []
  blocks.forEach((b, i) => { if (ids[i]) { if (b.type === 'function_call') b.call_id = ids[i]![1]; else b.id = ids[i]![1] } })
  return next
}
