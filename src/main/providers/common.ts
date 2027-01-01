import type { ModelSetup } from '../../shared/setup'
import type { ErrorInfo, HiddenReason, ProviderType, Tri, Usage } from '../../shared/types'

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface Route { type: ProviderType; baseUrl: string; apiKey: string | null; modelId: string; maxOutput: number | null; reasoning: Tri
  /** Runs on the user's own hardware. */
  own?: boolean
  llama?: boolean
  strata?: boolean
  timeouts?: Partial<Timeouts> }
export interface ToolSpec { name: string; description: string; schema: Record<string, unknown> }
export interface ToolCall { id: string; name: string; args: string }
export interface ImagePart { mime: string; base64: string }

export type Turn =
  | { role: 'user'; text: string; images: ImagePart[] }
  /** wire holds the provider's own form of the reply, so signatures and reasoning go back unchanged inside a tool loop. */
  | { role: 'assistant'; text: string; calls: ToolCall[]; wire?: unknown; /** Reasoning of an earlier reply, only set when the user wants the model to keep it. */ reasoning?: string }
  | { role: 'tool'; results: { id: string; name: string; text: string; failed: boolean }[] }

export interface StreamRequest {
  route: Route
  system: string
  turns: Turn[]
  tools: ToolSpec[]
  maxTokens?: number
  /** How much of the request the server has read, from 0 to 1. Only llama.cpp says that. */
  onRead?: (part: number) => void
  /** Called with a way to end the thinking of this reply early, when the server has one. */
  control?: (end: () => Promise<boolean>) => void
  /** After about so many tokens of thinking, the model should answer. For a server that takes this only at the start, which is Strata. */
  thinkTokens?: number
  /** Only values the user chose. A missing one is not sent. */
  setup?: Partial<Omit<ModelSetup, 'prompt' | 'contextLimit' | 'maxTokens'>>
}

export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  /** A piece of a tool call's input. The complete call comes with "done". */
  | { type: 'call'; text: string }
  | { type: 'done'; calls: ToolCall[]; usage: Omit<Usage, 'cost'> & { cost?: number }; cutOff: boolean; wire: unknown; /** Names of tool calls that were left out because the reply was cut off. */ cut?: string[] }

export interface FoundModel {
  modelId: string; name: string; tools: Tri; images: Tri; reasoning: Tri
  contextSize: number | null; maxOutput: number | null; priceIn: number | null; priceOut: number | null
  hint?: HiddenReason | null
}

export interface Timeouts { firstMs: number; idleMs: number }

export interface Adapter {
  stream(request: StreamRequest, signal: AbortSignal, fetch: FetchLike, timeouts: Timeouts): AsyncGenerator<StreamEvent>
  listModels(route: Omit<Route, 'modelId'>, signal: AbortSignal, fetch: FetchLike): Promise<FoundModel[]>
}

export class ModelError extends Error {
  constructor(readonly code: ErrorInfo['code'], message: string, readonly detail?: string) { super(message) }
}

/** The message, with what the provider itself said. The key was removed from that before. */
export const explain = (e: unknown): string => { const { message, detail } = e as ModelError; return detail ? `${message} It said: ${detail}` : message }

/** Removes the key and anything that looks like one from text that will be shown or stored. */
export function redact(text: string, secret: string | null): string {
  let out = secret && secret.length > 3 ? text.split(secret).join('[key removed]') : text
  out = out.replace(/\b(sk|key|AIza)[-_A-Za-z0-9]{16,}\b/g, '[key removed]')
  return out.slice(0, 1200)
}

export function httpError(status: number, body: string, headers: Headers | undefined, secret: string | null, own = false): ModelError {
  let said = body
  try {
    const parsed = JSON.parse(body)
    const error = Array.isArray(parsed) ? parsed[0]?.error : parsed.error
    said = (typeof error === 'string' ? error : error?.message) ?? parsed.message ?? parsed.detail ?? body
    if (typeof said !== 'string') said = JSON.stringify(said)
  } catch { /* not JSON */ }
  const detail = redact(`HTTP ${status}: ${said}`, secret)
  const wait = Number(headers?.get('retry-after'))
  if (/context (size|length|window)|too many tokens|prompt is too long|maximum context|exceed_context/i.test(said) && status < 500)
    return new ModelError('context', 'This conversation is too long for the model. Start a new chat, remove attachments, or choose a model with a larger context.', detail)
  if (own && (status === 401 || status === 403)) return new ModelError('auth', secret ? 'Your server did not accept the API key. Enter the key that the server was started with, in Settings under Edit.' : 'Your server wants an API key. Enter it in Settings under Edit.', detail)
  if (own && status === 524) return new ModelError('server', 'The tunnel to your server gave up, because the model did not begin to answer within about 100 seconds. It may still be reading a long conversation. A direct connection or a VPN has no such limit.', detail)
  if (own && status >= 502 && status <= 504) return new ModelError('server', 'The address answers, but the model server behind it does not. It may be starting, loading a model, or turned off.', detail)
  if (status === 401 || status === 403 || (status === 400 && /api.?key/i.test(said))) return new ModelError('auth', 'The provider did not accept the API key. Check the key in Settings, and that it may use this model.', detail)
  if (status === 402 || /insufficient.{0,20}(balance|quota|credit)|credit balance/i.test(said)) return new ModelError('billing', 'The provider says the account has no credit left.', detail)
  if (own && status === 429) return new ModelError('rate_limit', `Your server is busy with other requests.${wait > 0 ? ` Try again in ${wait} seconds.` : ' Wait a moment, then retry.'}`, detail)
  if (status === 429) return new ModelError('rate_limit', `The provider is limiting requests.${wait > 0 ? ` Try again in ${wait} seconds.` : ' Wait a moment, then retry.'}`, detail)
  if (status === 404) return new ModelError('not_found', 'The provider could not find this model or address. Check the model name and base URL.', detail)
  if (status === 408 || status === 504) return new ModelError('timeout', 'The provider took too long to answer.', detail)
  if (status >= 500) return new ModelError('server', 'The provider has a problem right now. Your message is saved, so you can retry.', detail)
  return new ModelError('bad_request', 'The provider rejected the request.', detail)
}

export function networkError(error: unknown, secret: string | null, started: boolean, own = false): ModelError {
  const e = error as { message?: string; code?: string; cause?: { code?: string; message?: string } }
  const detail = redact([e?.message, e?.cause?.code, e?.cause?.message].filter(Boolean).join(' · '), secret)
  if (started) return new ModelError('dropped', 'The connection was lost before the reply finished. The part that arrived is kept.', detail)
  if (/CERT|SSL|TLS/i.test(detail)) return new ModelError('offline', 'A secure connection could not be made. Check the address and the server certificate.', detail)
  if (/ENOTFOUND|EAI_AGAIN|NAME_NOT_RESOLVED/i.test(detail)) return new ModelError('offline', 'The server name could not be found. Check the address, and that your network or VPN is connected.', detail)
  if (own && /ECONNREFUSED|CONNECTION_REFUSED/i.test(detail)) return new ModelError('offline', 'The device answers, but no model server is running at this address. Start the server, or check the port.', detail)
  if (own) return new ModelError('offline', 'Your server could not be reached. The device may be off or asleep, or the network or VPN is not connected.', detail)
  return new ModelError('offline', 'The server could not be reached. Check that it is running and that the address is correct.', detail)
}

/** Aborts when the first byte or a later chunk takes too long. */
export class Watchdog {
  private controller = new AbortController()
  private timer: NodeJS.Timeout | undefined
  timedOut = false
  readonly signal: AbortSignal

  constructor(outer: AbortSignal, private timeouts: Timeouts) {
    this.signal = AbortSignal.any([outer, this.controller.signal])
    this.arm(timeouts.firstMs)
  }

  beat(): void { this.arm(this.timeouts.idleMs) }
  stop(): void { clearTimeout(this.timer) }

  private arm(ms: number): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timedOut = true; this.controller.abort() }, ms)
  }
}

export const timeoutError = (started: boolean): ModelError =>
  new ModelError('timeout', started ? 'The model stopped sending for too long, so Zorqel ended the request.' : 'The model did not start answering in time. A local model may still be loading.')

/** Splits a leading <think>...</think> block, which some local models put in their normal text. */
export class ThinkSplitter {
  private buffer = ''
  private state: 'start' | 'thinking' | 'text' = 'start'

  push(chunk: string): { type: 'text' | 'reasoning'; text: string }[] {
    this.buffer += chunk
    const out: { type: 'text' | 'reasoning'; text: string }[] = []
    if (this.state === 'start') {
      const trimmed = this.buffer.trimStart()
      if ('<think>'.startsWith(trimmed.slice(0, 7)) && trimmed.length < 7) return out
      if (trimmed.startsWith('<think>')) { this.state = 'thinking'; this.buffer = trimmed.slice(7) } else this.state = 'text'
    }
    if (this.state === 'thinking') {
      const end = this.buffer.indexOf('</think>')
      if (end >= 0) {
        if (end > 0) out.push({ type: 'reasoning', text: this.buffer.slice(0, end) })
        this.buffer = this.buffer.slice(end + 8).trimStart()
        this.state = 'text'
      } else {
        const keep = 7 // a partial closing tag may be at the end
        if (this.buffer.length > keep) { out.push({ type: 'reasoning', text: this.buffer.slice(0, -keep) }); this.buffer = this.buffer.slice(-keep) }
        return out
      }
    }
    if (this.buffer) out.push({ type: 'text', text: this.buffer })
    this.buffer = ''
    return out
  }

  flush(): { type: 'text' | 'reasoning'; text: string }[] {
    if (!this.buffer) return []
    const type = this.state === 'thinking' ? 'reasoning' as const : 'text' as const
    const text = this.buffer
    this.buffer = ''
    return [{ type, text }]
  }
}
