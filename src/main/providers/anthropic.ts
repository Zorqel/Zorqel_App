import Anthropic from '@anthropic-ai/sdk'
import {
  httpError, ModelError, networkError, timeoutError, Watchdog,
  type Adapter, type FetchLike, type FoundModel, type Route, type StreamEvent, type StreamRequest, type Timeouts, type Turn
} from './common'
import type { Tri } from '../../shared/types'

/**
 * Only the key the user typed is used. Passing apiKey explicitly stops the SDK from looking for
 * environment variables or sign-ins that belong to other apps, which Zorqel must never reuse.
 */
function client(route: Omit<Route, 'modelId'>, fetch: FetchLike): Anthropic {
  if (!route.apiKey) throw new ModelError('auth', 'This connection needs an API key. Add one in Settings.')
  return new Anthropic({ apiKey: route.apiKey, authToken: null, baseURL: route.baseUrl.replace(/\/+$/, ''), maxRetries: 0, fetch: fetch as never })
}

function toMessages(turns: Turn[]): Anthropic.MessageParam[] {
  return turns.map((turn): Anthropic.MessageParam => {
    if (turn.role === 'user') {
      return {
        role: 'user',
        content: [
          ...turn.images.map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mime as 'image/png', data: i.base64 } })),
          { type: 'text' as const, text: turn.text }
        ]
      }
    }
    if (turn.role === 'assistant') {
      if (turn.wire) return { role: 'assistant', content: turn.wire as Anthropic.ContentBlockParam[] }
      return {
        role: 'assistant',
        content: [
          ...(turn.text.trim() ? [{ type: 'text' as const, text: turn.text }] : []),
          ...turn.calls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: JSON.parse(c.args) as Record<string, unknown> }))
        ]
      }
    }
    return { role: 'user', content: turn.results.map((r) => ({ type: 'tool_result' as const, tool_use_id: r.id, content: r.text, is_error: r.failed })) }
  })
}

function convert(error: unknown, route: Omit<Route, 'modelId'>, started: boolean): ModelError {
  if (error instanceof ModelError) return error
  if (error instanceof Anthropic.APIConnectionError) return networkError(error, route.apiKey, started)
  if (error instanceof Anthropic.APIError) {
    // Errors sent inside a running stream have no HTTP status.
    const type = (error.error as { error?: { type?: string } } | undefined)?.error?.type
    const status = error.status ?? (type === 'rate_limit_error' ? 429 : 529)
    return httpError(status, JSON.stringify(error.error ?? { message: error.message }), error.headers, route.apiKey)
  }
  return networkError(error, route.apiKey, started)
}

const tri = (value: { supported?: boolean } | null | undefined): Tri => (value == null ? 'unknown' : value.supported ? 'yes' : 'no')

export const anthropicAdapter: Adapter = {
  async *stream(request: StreamRequest, signal: AbortSignal, fetch: FetchLike, timeouts: Timeouts): AsyncGenerator<StreamEvent> {
    const { route } = request
    const dog = new Watchdog(signal, timeouts)
    let started = false
    try {
      const stream = client(route, fetch).messages.stream({
        model: route.modelId,
        max_tokens: request.maxTokens ?? Math.min(route.maxOutput ?? 8192, 64_000),
        ...(request.system ? { system: request.system } : {}),
        ...(route.reasoning === 'yes' ? { thinking: { type: 'adaptive' as const, display: 'summarized' as const } } : {}),
        ...(request.setup?.reasoning && route.reasoning === 'yes' ? { output_config: { effort: request.setup.reasoning as 'high' } } : {}),
        ...(request.tools.length ? { tools: request.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema as Anthropic.Tool.InputSchema })) } : {}),
        cache_control: { type: 'ephemeral' },
        messages: toMessages(request.turns)
      }, { signal: dog.signal })
      let stopped = false
      for await (const event of stream) {
        dog.beat()
        if (event.type === 'message_stop') stopped = true
        if (event.type !== 'content_block_delta') continue
        if (event.delta.type === 'text_delta') { started = true; yield { type: 'text', text: event.delta.text } }
        else if (event.delta.type === 'thinking_delta' && event.delta.thinking) { started = true; yield { type: 'reasoning', text: event.delta.thinking } }
        else if (event.delta.type === 'input_json_delta' && event.delta.partial_json) { started = true; yield { type: 'call', text: event.delta.partial_json } }
      }
      if (!stopped) throw new ModelError('dropped', 'The connection was lost before the reply finished. The part that arrived is kept.')
      const message = await stream.finalMessage()
      if (message.stop_reason === 'refusal') throw new ModelError('refused', 'The model declined this request for safety reasons.', message.stop_details?.explanation ?? undefined)
      const calls = message.stop_reason === 'tool_use'
        ? message.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: JSON.stringify(b.input) }))
        : []
      const cut = calls.length ? [] : message.content.filter((b) => b.type === 'tool_use').map((b) => b.name)
      yield {
        type: 'done', calls, wire: message.content, ...(cut.length ? { cut } : {}),
        cutOff: message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded',
        usage: { input: message.usage.input_tokens, output: message.usage.output_tokens, cacheRead: message.usage.cache_read_input_tokens ?? 0, cacheWrite: message.usage.cache_creation_input_tokens ?? 0 }
      }
    } catch (error) {
      if (signal.aborted) return
      if (dog.timedOut) throw timeoutError(started)
      throw convert(error, route, started)
    } finally { dog.stop() }
  },

  async listModels(route, signal, fetch): Promise<FoundModel[]> {
    try {
      const found: FoundModel[] = []
      for await (const m of client(route, fetch).models.list({ limit: 100 }, { signal })) {
        const caps = m.capabilities
        found.push({
          modelId: m.id, name: m.display_name, tools: 'yes', images: tri(caps?.image_input),
          reasoning: tri(caps?.thinking?.types?.adaptive), contextSize: m.max_input_tokens ?? null, maxOutput: m.max_tokens ?? null, priceIn: null, priceOut: null
        })
      }
      return found
    } catch (error) { throw convert(error, route, false) }
  }
}
