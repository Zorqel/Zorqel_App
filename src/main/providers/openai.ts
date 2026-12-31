import {
  httpError, ModelError, networkError, redact, ThinkSplitter, timeoutError, Watchdog,
  type Adapter, type FetchLike, type FoundModel, type Route, type StreamEvent, type StreamRequest, type Timeouts, type ToolCall, type Turn
} from './common'
import { endThinking } from '../served'
import { streamResponses } from './responses'
import type { Tri } from '../../shared/types'

const join = (base: string, path: string): string => `${base.replace(/\/+$/, '')}/${path}`

function headers(route: { apiKey: string | null }): Record<string, string> {
  return { 'content-type': 'application/json', ...(route.apiKey ? { authorization: `Bearer ${route.apiKey}` } : {}) }
}

function toMessages(system: string, turns: Turn[]): unknown[] {
  const out: unknown[] = system ? [{ role: 'system', content: system }] : []
  for (const turn of turns) {
    if (turn.role === 'user') {
      out.push({
        role: 'user',
        content: turn.images.length
          ? [...turn.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.base64}` } })), { type: 'text', text: turn.text }]
          : turn.text
      })
    } else if (turn.role === 'assistant') {
      out.push(turn.wire ?? {
        role: 'assistant', content: turn.text, ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
        ...(turn.calls.length ? { tool_calls: turn.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) } : {})
      })
    } else {
      for (const r of turn.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.failed ? `Error: ${r.text}` : r.text })
    }
  }
  return out
}

export async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop()!
    for (const line of lines) if (line.startsWith('data:')) yield line.slice(5).trim()
  }
  if (buffer.startsWith('data:')) yield buffer.slice(5).trim()
}

const has = (list: unknown, value: string): Tri => (Array.isArray(list) ? (list.includes(value) ? 'yes' : 'no') : 'unknown')
const num = (value: unknown): number | null => (Number.isFinite(Number(value)) && value !== null && value !== '' && Number(value) > 0 ? Number(value) : null)
const perMillion = (value: unknown): number | null => (value === undefined || value === null || !(Number(value) >= 0) ? null : Number((Number(value) * 1e6).toPrecision(8)))

/** The user's own values, in the names each service documents. A strict server answers with an error, which the user then sees. */
function chosen(type: Route['type'], s: StreamRequest['setup'] = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, name] of [['temperature', 'temperature'], ['topP', 'top_p'], ['topK', 'top_k'], ['minP', 'min_p'], ['presence', 'presence_penalty']] as const) if (s[key] != null) out[name] = s[key]
  if (type !== 'custom') return { ...out, ...(s.reasoning ? { reasoning_effort: s.reasoning === 'off' ? 'none' : s.reasoning } : {}) }
  // Local servers hand these to the model's chat template. Qwen4 rejects a switch and a level that disagree, so only one of them is sent.
  const template = { ...(!s.reasoning ? {} : s.reasoning === 'off' || s.reasoning === 'on' ? { enable_thinking: s.reasoning === 'on' } : { reasoning_effort: s.reasoning }), ...(s.preserve != null ? { preserve_thinking: s.preserve } : {}) }
  return { ...out, ...(Object.keys(template).length ? { chat_template_kwargs: template } : {}) }
}

export const openaiAdapter: Adapter = {
  async *stream(request: StreamRequest, signal: AbortSignal, fetch: FetchLike, timeouts: Timeouts): AsyncGenerator<StreamEvent> {
    const { route } = request
    if (route.type === 'openai') { yield* streamResponses(request, signal, fetch, timeouts); return }
    const body: Record<string, unknown> = { model: route.modelId, messages: toMessages(request.system, request.turns), stream: true }
    // Mistral reports usage without being asked and does not document this option.
    if (route.type !== 'mistral') body.stream_options = { include_usage: true }
    if (request.tools.length) body.tools = request.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }))
    if (request.maxTokens) body.max_tokens = request.maxTokens
    Object.assign(body, chosen(route.type, request.setup))
    const steer = route.llama ? request.control : undefined
    if (steer) body.reasoning_control = true
    // Reading a long conversation can take minutes. Without a sign of life, a tunnel or proxy in between ends the connection after about 100 seconds.
    if (route.llama) Object.assign(body, { return_progress: true, sse_ping_interval: 15 })
    if (route.strata && request.thinkTokens && request.setup?.reasoning !== 'off') body.reasoning_budget_tokens = request.thinkTokens
    let steered = false

    const dog = new Watchdog(signal, timeouts)
    let started = false
    try {
      const response = await fetch(join(route.baseUrl, 'chat/completions'), { method: 'POST', headers: headers(route), body: JSON.stringify(body), signal: dog.signal, redirect: 'error' })
      if (!response.ok) throw httpError(response.status, await response.text(), response.headers, route.apiKey, route.own)
      if (!response.body || !/event-stream/.test(response.headers.get('content-type') ?? 'event-stream'))
        throw new ModelError('bad_response', 'The server answered, but not in the expected streaming format. Check that the base URL points to an OpenAI-compatible API, usually ending in /v1.', redact(await response.text(), route.apiKey))

      const splitter = new ThinkSplitter()
      const calls: (ToolCall & { raw: Record<string, unknown> })[] = []
      let text = '', reasoning = '', finish: string | null = null, ended = false, extra: Record<string, unknown> = {}
      let usage: Extract<StreamEvent, { type: 'done' }>['usage'] = { input: null, output: null }

      for await (const data of sse(response.body)) {
        dog.beat()
        if (data === '[DONE]') { ended = true; break }
        if (!data) continue
        let part: any
        try { part = JSON.parse(data) } catch {
          throw new ModelError('bad_response', 'The server sent data Zorqel could not read. The part that arrived is kept.', redact(data, route.apiKey))
        }
        if (steer && !steered && typeof part.id === 'string' && part.id) { steered = true; steer(() => endThinking(route, part.id, fetch)) }
        if (part.error) throw httpError(Number(part.error.code) || 500, JSON.stringify(part), undefined, route.apiKey, route.own)
        if (part.usage) {
          const cached = part.usage.prompt_tokens_details?.cached_tokens ?? part.usage.prompt_cache_hit_tokens ?? 0
          usage = {
            input: typeof part.usage.prompt_tokens === 'number' ? Math.max(0, part.usage.prompt_tokens - cached) : null,
            output: part.usage.completion_tokens ?? null, cacheRead: cached,
            ...(route.type === 'openrouter' && typeof part.usage.cost === 'number' ? { cost: part.usage.cost } : {})
          }
        }
        const read = part.prompt_progress
        if (read && typeof read.processed === 'number' && read.total > 0) request.onRead?.(Math.min(1, read.processed / read.total))
        const choice = part.choices?.[0]
        if (!choice) continue
        if (choice.finish_reason) finish = choice.finish_reason
        const delta = choice.delta ?? {}
        const thought = delta.reasoning_content ?? delta.reasoning
        if (typeof thought === 'string' && thought) { started = true; reasoning += thought; yield { type: 'reasoning', text: thought } }
        if (delta.reasoning_details) extra = { reasoning_details: [...((extra.reasoning_details as unknown[]) ?? []), ...delta.reasoning_details] }
        // Mistral can send content as a list of text and thinking parts.
        const parts: any[] = typeof delta.content === 'string' ? [{ type: 'text', text: delta.content }] : Array.isArray(delta.content) ? delta.content : []
        for (const p of parts) {
          const events = p.type === 'thinking'
            ? [{ type: 'reasoning' as const, text: (p.thinking ?? []).map((t: any) => t.text ?? '').join('') }]
            : p.text ? splitter.push(p.text) : []
          for (const event of events) {
            if (!event.text) continue
            started = true
            if (event.type === 'text') text += event.text
            else reasoning += event.text
            yield event
          }
        }
        for (const c of delta.tool_calls ?? []) {
          started = true
          const index = c.index ?? (c.id ? calls.length : Math.max(0, calls.length - 1))
          const call = (calls[index] ??= { id: '', name: '', args: '', raw: {} })
          if (c.id) call.id = c.id
          if (c.function?.name) call.name += c.function.name
          if (c.function?.arguments) {
            const piece = typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments)
            call.args += piece
            yield { type: 'call', text: piece }
          }
          // Gemini needs its thought signature back, unchanged.
          if (c.extra_content) call.raw.extra_content = c.extra_content
        }
      }
      for (const event of splitter.flush()) { if (event.type === 'text') text += event.text; else reasoning += event.text; yield event }
      if (!ended && !finish) throw new ModelError('dropped', 'The connection was lost before the reply finished. The part that arrived is kept.')
      if (finish === 'content_filter') throw new ModelError('refused', "The provider's safety filter stopped this reply.")

      const complete = calls.filter(Boolean).filter((c) => c.name)
      complete.forEach((c, i) => { c.id ||= `call_${Date.now()}_${i}` })
      const wire = {
        role: 'assistant', content: text || (complete.length ? null : ''), ...extra,
        ...(reasoning && (route.type === 'deepseek' || route.type === 'custom') ? { reasoning_content: reasoning } : {}),
        ...(complete.length ? { tool_calls: complete.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' }, ...c.raw })) } : {})
      }
      const cutOff = finish === 'length'
      // A cut-off reply may hold half a tool call, which must never run.
      yield { type: 'done', calls: cutOff ? [] : complete.map(({ id, name, args }) => ({ id, name, args: args || '{}' })), usage, cutOff, wire, ...(cutOff && complete.length ? { cut: complete.map((c) => c.name) } : {}) }
    } catch (error) {
      if (signal.aborted) return
      if (dog.timedOut) throw timeoutError(started)
      throw error instanceof ModelError ? error : networkError(error, route.apiKey, started, route.own)
    } finally { dog.stop() }
  },

  async listModels(route, signal, fetch): Promise<FoundModel[]> {
    try {
      const google = route.type === 'gemini'
      const url = google ? join(route.baseUrl.replace(/\/openai\/?$/, ''), 'models?pageSize=1000') : join(route.baseUrl, 'models')
      const response = await fetch(url, { headers: google ? { 'x-goog-api-key': route.apiKey ?? '' } : headers(route), signal, redirect: 'error' })
      const raw = await response.text()
      if (!response.ok) throw httpError(response.status, raw, response.headers, route.apiKey, route.own)
      let list: any[]
      try {
        const parsed = JSON.parse(raw)
        list = google ? parsed.models : Array.isArray(parsed) ? parsed : parsed.data
        if (!Array.isArray(list)) throw new Error('no list')
      } catch {
        throw new ModelError('bad_response', 'The server answered, but did not return a model list. Check the base URL, or add a model by name.', redact(raw, route.apiKey))
      }
      if (google) {
        return list.filter((m) => m.supportedGenerationMethods?.includes('generateContent')).map((m) => ({
          ...blank(String(m.name).replace(/^models\//, ''), m.displayName), contextSize: num(m.inputTokenLimit), maxOutput: num(m.outputTokenLimit),
          reasoning: typeof m.thinking === 'boolean' ? (m.thinking ? 'yes' : 'no') : 'unknown'
        }))
      }
      return list
        .filter((m) => typeof m?.id === 'string' && !(Array.isArray(m.architecture?.output_modalities) && !m.architecture.output_modalities.includes('text')))
        .map((m): FoundModel => ({
          modelId: m.id, name: m.name && m.name !== m.id ? String(m.name) : m.id.split(/[\\/]/).pop()!.replace(/\.gguf$/i, '') || m.id,
          tools: m.supported_parameters ? has(m.supported_parameters, 'tools') : tri(m.capabilities?.function_calling),
          images: m.architecture ? has(m.architecture.input_modalities, 'image') : tri(m.capabilities?.vision),
          reasoning: m.supported_parameters ? has(m.supported_parameters, 'reasoning') : tri(m.capabilities?.reasoning),
          contextSize: num(m.context_length) ?? num(m.meta?.n_ctx) ?? num(m.max_context_length) ?? num(m.max_model_len),
          maxOutput: num(m.top_provider?.max_completion_tokens),
          hint: hintOf(m, route.type),
          priceIn: route.type === 'openrouter' ? perMillion(m.pricing?.prompt) : null,
          priceOut: route.type === 'openrouter' ? perMillion(m.pricing?.completion) : null
        }))
    } catch (error) {
      if (error instanceof ModelError) throw error
      if ((error as Error).name === 'TimeoutError') throw timeoutError(false)
      throw networkError(error, route.apiKey, false, route.own)
    }
  }
}

/** Mistral and OpenRouter say in their lists what a model is for and when it goes away. */
function hintOf(m: any, type: string): 'other_use' | 'old' | 'duplicate' | null {
  if (m.capabilities?.completion_chat === false) return 'other_use'
  if (m.archived === true || m.deprecation || m.expiration_date) return 'old'
  if (type !== 'openrouter') return null
  if (String(m.id).startsWith('~')) return 'duplicate'
  return typeof m.created === 'number' && Date.now() / 1000 - m.created > 270 * 86_400 ? 'old' : null
}

const tri = (value: unknown): Tri => (value === true ? 'yes' : value === false ? 'no' : 'unknown')
const blank = (modelId: string, name?: string): FoundModel => ({ modelId, name: name ?? modelId, tools: 'unknown', images: 'unknown', reasoning: 'unknown', contextSize: null, maxOutput: null, priceIn: null, priceOut: null })
export type { Route }
