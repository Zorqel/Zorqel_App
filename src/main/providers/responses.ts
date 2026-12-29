import { httpError, ModelError, networkError, redact, timeoutError, Watchdog, type FetchLike, type StreamEvent, type StreamRequest, type Timeouts, type Turn } from './common'
import { sse } from './openai'

/**
 * OpenAI's own interface. Its newer models only use tools and thinking together here.
 * Nothing is stored at OpenAI: "store" is off, and the encrypted reasoning goes back and forth instead.
 */
function toInput(turns: Turn[]): unknown[] {
  return turns.flatMap((t): unknown[] => {
    if (t.role === 'user') return [{ role: 'user', content: [...t.images.map((i) => ({ type: 'input_image', image_url: `data:${i.mime};base64,${i.base64}` })), { type: 'input_text', text: t.text }] }]
    if (t.role === 'tool') return t.results.map((r) => ({ type: 'function_call_output', call_id: r.id, output: r.failed ? `Error: ${r.text}` : r.text }))
    // A reply from the older interface has another form, so it is built again from its parts.
    if (Array.isArray(t.wire)) return t.wire
    return [...(t.text.trim() ? [{ role: 'assistant', content: t.text }] : []), ...t.calls.map((c) => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: c.args }))]
  })
}

export async function* streamResponses(request: StreamRequest, signal: AbortSignal, fetch: FetchLike, timeouts: Timeouts): AsyncGenerator<StreamEvent> {
  const { route } = request, effort = request.setup?.reasoning
  const body = {
    model: route.modelId, input: toInput(request.turns), stream: true, store: false, ...(request.system ? { instructions: request.system } : {}), ...(request.maxTokens ? { max_output_tokens: request.maxTokens } : {}),
    ...(effort ? { reasoning: { effort: effort === 'off' ? 'none' : effort } } : {}),
    // Without "strict: false" OpenAI would change the meaning of optional fields.
    ...(request.tools.length ? { tools: request.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.schema, strict: false })) } : {})
  }
  const dog = new Watchdog(signal, timeouts)
  let started = false
  try {
    const response = await fetch(`${route.baseUrl.replace(/\/+$/, '')}/responses`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${route.apiKey ?? ''}` }, body: JSON.stringify(body), signal: dog.signal, redirect: 'error' })
    if (!response.ok) throw httpError(response.status, await response.text(), response.headers, route.apiKey)
    if (!response.body) throw new ModelError('bad_response', 'The server sent an empty answer.')
    for await (const data of sse(response.body)) {
      if (!data || data === '[DONE]') continue
      let e: any
      try { e = JSON.parse(data) } catch { throw new ModelError('bad_response', 'The server sent data Zorqel could not read. The part that arrived is kept.', redact(data, route.apiKey)) }
      // These come at once and say nothing. The model may then think for minutes without a word.
      if (e.type !== 'response.created' && e.type !== 'response.in_progress' && e.type !== 'response.queued') dog.beat()
      if (e.type === 'response.output_text.delta' || e.type === 'response.refusal.delta') { started = true; yield { type: 'text', text: e.delta } }
      else if (e.type === 'response.reasoning_summary_text.delta' || e.type === 'response.reasoning_text.delta') { started = true; yield { type: 'reasoning', text: e.delta } }
      else if (e.type === 'response.function_call_arguments.delta') { started = true; yield { type: 'call', text: e.delta } }
      else if (e.type === 'error') throw httpError(Number(e.status) || 500, JSON.stringify({ error: { message: e.message ?? e.error?.message, code: e.code } }), undefined, route.apiKey)
      else if (e.type === 'response.failed') throw httpError(e.response?.error?.code === 'rate_limit_exceeded' ? 429 : 500, JSON.stringify({ error: e.response?.error ?? { message: 'The reply failed.' } }), undefined, route.apiKey)
      else if (e.type === 'response.completed' || e.type === 'response.incomplete') {
        const { output = [], usage, incomplete_details } = e.response
        if (incomplete_details?.reason === 'content_filter') throw new ModelError('refused', "The provider's safety filter stopped this reply.")
        const cutOff = e.type === 'response.incomplete', calls = output.filter((o: any) => o.type === 'function_call'), cached = usage?.input_tokens_details?.cached_tokens ?? 0
        yield {
          type: 'done', cutOff, calls: cutOff ? [] : calls.map((c: any) => ({ id: c.call_id, name: c.name, args: c.arguments || '{}' })), ...(cutOff && calls.length ? { cut: calls.map((c: any) => c.name) } : {}),
          wire: output, usage: { input: usage ? Math.max(0, usage.input_tokens - cached) : null, output: usage?.output_tokens ?? null, cacheRead: cached }
        }
        return
      }
    }
    throw new ModelError('dropped', 'The connection was lost before the reply finished. The part that arrived is kept.')
  } catch (error) {
    if (signal.aborted) return
    if (dog.timedOut) throw timeoutError(started)
    throw error instanceof ModelError ? error : networkError(error, route.apiKey, started)
  } finally { dog.stop() }
}
