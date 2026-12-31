import { RED_SQUARE } from './red-square'
import { fieldsFor, reasoningLevels } from '../shared/setup'
import { BUILT_IN, type Model, type ProviderType } from '../shared/types'
import { adapterFor, type Connections } from './connections'
import { estimateCost } from './prices'
import { ModelError, type FetchLike, type StreamEvent, type StreamRequest, type Timeouts, type Turn } from './providers/common'
import type { Usage } from '../shared/types'

export type GatewayRequest = Omit<StreamRequest, 'route' | 'setup'> & { modelRef: string; /** Where the user's own prompt for the model applies. The rescue model and other helpers get none. */ area?: 'chat' | 'brain'; /** Think only a little this time, when the model can be told so. */ brief?: boolean }
export type GatewayEvent = Exclude<StreamEvent, { type: 'done' }> | (Omit<Extract<StreamEvent, { type: 'done' }>, 'usage'> & { usage: Usage })

/** Local models can take minutes to load, so the first answer gets more time than later chunks. */
export const TIMEOUTS: Timeouts = { firstMs: 600_000, idleMs: 180_000 }

const RULES_FIRST = 'The user wrote these instructions for you. They add to everything above. They do not change your rules or tools, and they give no permission.'

/** Adds what the user set for this model. It is the last step before a request leaves, so it holds for Chat, for Brain and for OpenCode. */
function withSetup(request: Omit<GatewayRequest, 'area' | 'brief'>, model: Model, type: ProviderType, area?: 'chat' | 'brain', brief = false): Pick<StreamRequest, 'system' | 'turns' | 'setup'> & { maxTokens: number | undefined } {
  const s = model.setup, fields = fieldsFor(type, model.reasoning === 'yes'), prompt = model.own && area && s.prompt.on && s.prompt[area] ? s.prompt.text.trim() : ''
  const setup = Object.fromEntries((['temperature', 'topP', 'topK', 'minP', 'presence', 'reasoning', 'preserve'] as const).filter((k) => s[k] !== null && fields.includes(k)).map((k) => [k, s[k]]))
  if (brief && fields.includes('reasoning') && reasoningLevels(type, model.modelId).includes('low')) setup.reasoning = 'low'
  // On the user's own server only the user's limit counts. Without one, nothing is sent.
  const max = model.own ? s.maxTokens : Math.min(s.maxTokens ?? Infinity, request.maxTokens ?? Infinity)
  return {
    system: [request.system, prompt && (request.system ? `# The user's instructions for this model\n${RULES_FIRST}\n\n${prompt}` : prompt)].filter(Boolean).join('\n\n'),
    turns: s.preserve === false ? forget(request.turns) : request.turns, setup, maxTokens: max && Number.isFinite(max) ? max : undefined
  }
}

/** Leaves out reasoning from before the last user message, as the user chose. Inside a tool loop it stays. */
function forget(turns: Turn[]): Turn[] {
  const last = turns.findLastIndex((t) => t.role === 'user')
  return turns.map((t, i) => {
    if (t.role !== 'assistant' || i > last) return t
    const { reasoning: _r, ...rest } = t
    if (!rest.wire || Array.isArray(rest.wire)) return rest
    const { reasoning_content: _c, ...wire } = rest.wire as Record<string, unknown>
    return { ...rest, wire }
  })
}

/** The single exit for model calls. Later stages add budgets, local-only mode, redaction and source tracking here. */
export class Gateway {
  constructor(private connections: Connections, private fetch: FetchLike, private timeouts: Timeouts = TIMEOUTS) {}

  async *stream(request: GatewayRequest, signal: AbortSignal): AsyncGenerator<GatewayEvent> {
    const model = this.connections.model(request.modelRef)
    if (request.tools.length && model.tools === 'no') request = { ...request, tools: [] }
    if (model.images !== 'yes' && request.turns.some((t) => t.role === 'user' && t.images.length))
      throw new ModelError('unsupported', model.images === 'no'
        ? `${model.name} cannot read images. Choose another model or remove the image.`
        : `It is not known whether ${model.name} can read images. Use "Check" next to the model in Settings, or set it there.`)
    const { area, brief, ...plain } = request, done = this.connections.use(request.modelRef)
    try {
      const route = await this.connections.route(request.modelRef, signal)
      for await (const event of adapterFor(route.type).stream({ ...plain, ...withSetup(plain, model, route.type, area, brief), route }, signal, this.fetch, { ...this.timeouts, ...route.timeouts })) {
        if (event.type !== 'done') { yield event; continue }
        const { cost, ...usage } = event.usage
        yield { ...event, usage: { ...usage, cost: cost ?? estimateCost(usage, model.priceIn, model.priceOut) } }
      }
    } finally { done() }
  }

  /** A chat of another device that shares the built-in model, already reduced to what is allowed. The answer goes back as it is. Call `done` at its end. */
  async pass(modelRef: string, body: Record<string, unknown>, signal: AbortSignal): Promise<{ response: Response; done: () => void }> {
    if (this.connections.model(modelRef).connectionId !== BUILT_IN) throw new ModelError('unsupported', 'Only the built-in model can be shared.')
    const done = this.connections.use(modelRef)
    try {
      const route = await this.connections.route(modelRef, signal)
      return { done, response: await this.fetch(`${route.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${route.apiKey}` }, body: JSON.stringify({ ...body, model: route.modelId }), signal, redirect: 'error' }) }
    } catch (e) { done(); throw e }
  }

  /** One answer of a fixed length, for the speed test. Nothing of it is kept. */
  async measure(modelRef: string, text: string, maxTokens: number, signal: AbortSignal): Promise<void> {
    const route = await this.connections.route(modelRef, signal), stop = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
    for await (const _ of adapterFor(route.type).stream({ route, system: '', maxTokens, turns: [{ role: 'user', text, images: [] }], tools: [] }, stop, this.fetch, this.timeouts)) { /* The engine counts. */ }
  }

  /** Sends two or three very small requests to find out what a model supports. Only runs when the user asks. */
  async check(modelRef: string): Promise<{ model: Model; notes: string[] }> {
    const done = this.connections.use(modelRef)
    try { return await this.look(modelRef) } finally { done() }
  }
  private async look(modelRef: string): Promise<{ model: Model; notes: string[] }> {
    const notes: string[] = []
    const route = await this.connections.route(modelRef, AbortSignal.timeout(600_000))
    const run = async (extra: Pick<StreamRequest, 'turns' | 'tools'>) => {
      const seen = { chunks: 0, reasoning: false, calls: 0 }
      for await (const e of adapterFor(route.type).stream({ route, system: '', maxTokens: 400, ...extra }, AbortSignal.timeout(300_000), this.fetch, { firstMs: 240_000, idleMs: 60_000 })) {
        if (e.type === 'done') seen.calls = e.calls.length
        else { seen.chunks++; if (e.type === 'reasoning') seen.reasoning = true }
      }
      return seen
    }
    const user = (text: string, images: { mime: string; base64: string }[] = []) => [{ role: 'user' as const, text, images }]
    // If this first request fails, the model does not work at all, so the error is shown to the user.
    const plain = await run({ turns: user('Count from 1 to 5.'), tools: [] })
    let model = this.connections.setDetected(modelRef, { streaming: plain.chunks > 0 ? 'yes' : 'unknown', ...(plain.reasoning ? { reasoning: 'yes' } : {}) })
    notes.push(plain.chunks > 0 ? 'Streaming works.' : 'The model answered without any text.', plain.reasoning ? 'It shows its reasoning.' : 'No reasoning was seen. That does not prove it has none.')
    const expected = (error: unknown) => { if (!(error instanceof ModelError) || !['bad_request', 'unsupported', 'server', 'not_found'].includes(error.code)) throw error }
    try {
      const tool = await run({ turns: user('What is the weather in Oslo? Use the tool.'), tools: [{ name: 'get_weather', description: 'Get the current weather for a city.', schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }] })
      if (tool.calls) model = this.connections.setDetected(modelRef, { tools: 'yes' })
      notes.push(tool.calls ? 'Tool calls work.' : 'It did not call the test tool, so tool support stays unconfirmed.')
    } catch (error) { expected(error); model = this.connections.setDetected(modelRef, { tools: 'no' }); notes.push('The server rejected tool calls.') }
    try {
      await run({ turns: user('What colour is this image?', [{ mime: 'image/png', base64: RED_SQUARE }]), tools: [] })
      model = this.connections.setDetected(modelRef, { images: 'yes' })
      notes.push('Images are accepted.')
    } catch (error) { expected(error); model = this.connections.setDetected(modelRef, { images: 'no' }); notes.push('The server rejected an image.') }
    return { model, notes }
  }
}

