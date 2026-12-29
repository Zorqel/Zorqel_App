import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Seen { method: string; path: string; headers: IncomingMessage['headers']; body: any }
/** rescue: what the rescue model answers to a report. final: what it answers in the final check. */
export interface Fake { url: string; /** What the server says about the size of a request. By default always 100 tokens. */ usage?: ((body: any) => number) | undefined; seen: Seen[]; rescue: (body: any) => Play | Promise<Play>; final: (body: any) => Play | Promise<Play>; /** The lesson the main model writes after a verified fix. */ lesson: () => string
  /** Decides what the main model does next. Without an answer, the script in the message counts. */
  main?: ((body: any) => Play | undefined) | undefined
  /** The pages of llama.cpp. Without them the server says 404. */
  contextLength?: number
  props?: object | undefined; slots?: object[] | undefined
  /** Answers for a planner, by the name of its form. */
  forms: Record<string, (body: any) => Play | Promise<Play>>
  close(): Promise<void> }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const KEY = 'test-key-1234567890abcdef'

/** Speaks both API formats. The last user message picks the behaviour, so tests cost nothing. */
export async function startFake(): Promise<Fake> {
  const seen: Seen[] = []
  const fake: Fake = { url: '', seen, forms: {}, rescue: () => advice(), final: () => ({ text: '{"failures": []}' }), lesson: () => JSON.stringify({ situation: 'The cart total is wrong for the first item.', wrong: 'The loop in total started at index 1.', worked: 'Start the loop in src/cart.js at 0.' }), close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) }) }
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => { raw += d })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null
      seen.push({ method: req.method!, path: req.url!, headers: req.headers, body })
      void handle(fake, req, res, body).catch(() => res.destroy())
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return fake
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
}

/** A message of the user. Pictures of a test follow a tool result and ask nothing. */
const asks = (m: any): boolean => m.role === 'user' && !flat(m.content).includes('Pictures from the test')
const flat = (content: any): string => (typeof content === 'string' ? content : (content ?? []).map((c: any) => c.text ?? '').join(' '))

async function handle(fake: Fake, req: IncomingMessage, res: ServerResponse, body: any): Promise<void> {
  const path = req.url!.split('?')[0]!
  const anthropic = !!req.headers['anthropic-version']
  const key = req.headers['x-goog-api-key'] ?? req.headers.authorization?.replace('Bearer ', '')
  if (key && key !== KEY) return json(res, 401, { error: { type: 'authentication_error', message: `Incorrect key provided: ${key}` } })
  if (path.endsWith('/redirect/v1/models')) { res.writeHead(302, { location: 'http://127.0.0.1:9/' }).end(); return }
  if (path.endsWith('/html/models')) { res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Router login</h1>'); return }
  if (path === '/props') return fake.props ? json(res, 200, fake.props) : json(res, 404, { error: { message: 'File Not Found' } })
  if (path === '/slots') return fake.slots ? json(res, 200, fake.slots) : json(res, 501, { error: { code: 501, message: 'This server does not support slots endpoint.' } })
  if (path.endsWith('/chat/completions/control')) { const known = thinkers.get(body.id); if (known) known.end = true; return json(res, 200, { success: !!known }) }
  if (path === '/tokenize') return json(res, 200, { tokens: String(body.content).split(/\s+/).filter(Boolean) })
  if (path.endsWith('/models')) {
    if (anthropic) return json(res, 200, { data: [{ type: 'model', id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', max_input_tokens: 1000000, max_tokens: 128000, capabilities: { image_input: { supported: true }, thinking: { supported: true, types: { adaptive: { supported: true } } } } }], has_more: false, first_id: 'a', last_id: 'a' })
    if (req.headers['x-goog-api-key']) return json(res, 200, { models: [{ name: 'models/gemini-test', displayName: 'Gemini Test', inputTokenLimit: 1000, outputTokenLimit: 100, supportedGenerationMethods: ['generateContent'], thinking: true }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] })
    return json(res, 200, { data: [
      { id: 'small-model.gguf', context_length: fake.contextLength ?? 8192, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, supported_parameters: ['tools', 'reasoning'], pricing: { prompt: '0.000001', completion: '0.000002' } },
      { id: 'text-only', architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
      { id: 'speech', architecture: { input_modalities: ['text'], output_modalities: ['audio'] } }
    ] })
  }
  if (anthropic) return anthropicReply(res, body)
  if (path.endsWith('/responses')) return responses(fake, res, req.headers.authorization ?? '', body)

  const messages: any[] = body.messages
  sizes.set(res, fake.usage?.(body) ?? 100)
  if (isLesson(body)) return perform(res, { text: fake.lesson() })
  if (isRescue(body)) return perform(res, await fake.rescue(body))
  if (isFinal(body)) return perform(res, await fake.final(body))
  // Before new work the model is asked for open choices. By default there are none.
  if (isQuestions(body) && !('submit_questions' in fake.forms)) return perform(res, { tool: 'submit_questions', args: { questions: [] } })
  const form = body.tools?.map((t: any) => t.function.name).find((n: string) => n in fake.forms)
  if (form) return perform(res, await fake.forms[form]!(body))
  const next = fake.main?.(body)
  if (next) return perform(res, next)
  const ask = flat([...messages].reverse().find(asks)?.content)
  const answered = messages.at(-1).role === 'tool' || !asks(messages.at(-1)) && messages.at(-1).role === 'user'
  const script = /RUN:(\[.*\])/s.exec(ask)
  if (script) return play(res, JSON.parse(script[1]!), messages)
  if (ask.includes('RATE')) return json(res, 429, { error: { message: 'Slow down' } }, { 'retry-after': '7' })
  if (ask.includes('BALANCE')) return json(res, 402, { error: { message: 'Insufficient Balance' } })
  if (ask.includes('TOOLONG')) return json(res, 400, { error: { message: 'the request exceeds the available context size' } })
  if (ask.includes('CRASH')) return json(res, 500, { error: { message: 'boom' } })
  if (ask.includes('NOTSTREAM')) return json(res, 200, { choices: [{ message: { content: 'hi' } }] })
  if (ask.includes('SILENT')) return
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
  const end = (finish = 'stop') => { send({}, finish); res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } } })}\n\n`); res.end('data: [DONE]\n\n') }
  if (ask.includes('SLOW')) { for (let i = 0; i < 400 && !res.destroyed; i++) { send({ content: `word${i} ` }); await sleep(25) } return end() }
  if (ask.includes('HANG')) { send({ content: 'partial ' }); return }
  if (ask.includes('DROP')) { send({ content: 'half an ans' }); await sleep(20); res.destroy(); return }
  if (ask.includes('EARLYEND')) { send({ content: 'half' }); res.end(); return }
  if (ask.includes('BROKEN')) { send({ content: 'ok so far' }); res.end('data: {"choices": [{"del\n\n'); return }
  if (ask.includes('MIDERROR')) { send({ content: 'start' }); res.end('data: {"error":{"code":429,"message":"overloaded"}}\n\n'); return }
  if (ask.includes('CUT')) { send({ tool_calls: [{ index: 0, id: 'x', function: { name: 'test__echo', arguments: '{"text": "ha' } }] }); return end('length') }
  if (ask.includes('BADARGS') && !answered) { send({ tool_calls: [{ index: 0, id: 'c1', function: { name: body.tools?.[0]?.function.name ?? 'none', arguments: '{not json' } }] }); return end('tool_calls') }
  if ((ask.includes('LOOP') || (ask.includes('TOOL') && !answered)) && body.tools?.length) {
    send({ reasoning_content: 'I should use a tool.' })
    const name = body.tools.find((t: any) => t.function.name.endsWith(ask.includes('SHOUT') ? 'shout' : 'echo'))?.function.name ?? body.tools[0].function.name
    send({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: '{"te' }, extra_content: { google: { thought_signature: 'SIG' } } }] })
    send({ tool_calls: [{ index: 0, function: { arguments: 'xt":"hello"}' } }] })
    return end('tool_calls')
  }
  if (ask.includes('MARKDOWN')) {
    send({ content: '# Title\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n```js\nconst x = 1\n```\n\n```html\n<h1 id="p">Hi</h1><script>document.getElementById("p").textContent = "ran"; fetch("https://example.com").catch(() => { document.body.dataset.network = "blocked" }); try { parent.document } catch { document.body.dataset.parent = "blocked" }</script>\n```\n\n<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>\n\n[bad](javascript:window.pwned=1) ![pic](https://example.com/leak.png)\n' })
    return end()
  }
  if (ask.includes('THINKTAG')) { for (const c of ['<thi', 'nk>deep tho', 'ught</th', 'ink>\n\nthe ans', 'wer']) send({ content: c }); return end() }
  if (answered) { send({ content: `Tool said: ${messages.at(-1).content}` }); return end() }
  for (const word of `Reply to: ${ask}`.split(/(?<= )/)) send({ content: word })
  end()
}

/** OpenAI's newer interface: the same scripted replies in its own form. Like the real one, it refuses the older form of tools. */
async function responses(fake: Fake, res: ServerResponse, authorization: string, body: any): Promise<void> {
  if (body.messages || body.tools?.some((t: any) => t.function)) return json(res, 400, { error: { message: 'Unknown parameter.' } })
  const messages = [...(body.instructions ? [{ role: 'system', content: body.instructions }] : []), ...body.input.flatMap((i: any) => {
    if (i.type === 'function_call_output') return [{ role: 'tool', tool_call_id: i.call_id, content: i.output }]
    if (i.type === 'function_call') return [{ role: 'assistant', content: '', tool_calls: [{ id: i.call_id, type: 'function', function: { name: i.name, arguments: i.arguments } }] }]
    return i.type === 'reasoning' ? [] : [{ role: i.role, content: flat(i.content) }]
  })]
  const inner = await fetch(`${fake.url}/inner/v1/chat/completions`, { method: 'POST', headers: { authorization }, body: JSON.stringify({ model: body.model, messages, ...(body.tools ? { tools: body.tools.map((t: any) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}), stream: true }) })
  if (!inner.ok) return json(res, inner.status, await inner.json())
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  send('response.created', { response: {} })
  const output: any[] = [{ type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'SEALED' }], calls: any[] = []
  let text = '', usage: any = null, finish = 'stop'
  for (const line of (await inner.text()).split('\n').filter((l) => l.startsWith('data: {'))) {
    const part = JSON.parse(line.slice(6)), d = part.choices?.[0]?.delta
    if (part.usage) usage = part.usage
    if (part.choices?.[0]?.finish_reason) finish = part.choices[0].finish_reason
    if (d?.content) { text += d.content; send('response.output_text.delta', { delta: d.content }) }
    for (const c of d?.tool_calls ?? []) { const call = (calls[c.index] ??= { type: 'function_call', call_id: c.id, name: c.function.name, arguments: '' }); call.arguments += c.function.arguments ?? ''; send('response.function_call_arguments.delta', { delta: c.function.arguments ?? '' }) }
  }
  if (text) output.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
  output.push(...calls)
  const kind = finish === 'length' ? 'response.incomplete' : 'response.completed'
  send(kind, { response: { output, ...(finish === 'length' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}), usage: usage && { input_tokens: usage.prompt_tokens, input_tokens_details: { cached_tokens: 40 }, output_tokens: usage.completion_tokens } } })
  res.end()
}

async function anthropicReply(res: ServerResponse, body: any): Promise<void> {
  const last = body.messages.at(-1)
  const ask = flat(last.content)
  const answered = Array.isArray(last.content) && last.content[0]?.type === 'tool_result'
  if (ask.includes('CRASH')) return json(res, 529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  const block = (index: number, content_block: object, deltas: object[]) => {
    send('content_block_start', { index, content_block })
    for (const delta of deltas) send('content_block_delta', { index, delta })
    send('content_block_stop', { index })
  }
  const end = (stop_reason: string, extra: object = {}) => { send('message_delta', { delta: { stop_reason, stop_sequence: null, ...extra }, usage: { output_tokens: 20 } }); send('message_stop', {}); res.end() }
  send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })
  if (ask.includes('DROP')) { send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }); send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'half' } }); await sleep(20); res.destroy(); return }
  if (ask.includes('REFUSE')) return end('refusal', { stop_details: { type: 'refusal', category: 'cyber', explanation: 'Not this one.' } })
  block(0, { type: 'thinking', thinking: '', signature: '' }, [{ type: 'thinking_delta', thinking: 'Let me think.' }, { type: 'signature_delta', signature: 'SIGNED' }])
  if (ask.includes('TOOL') && body.tools?.length && !answered) { block(1, { type: 'tool_use', id: 'toolu_1', name: body.tools[0].name, input: {} }, [{ type: 'input_json_delta', partial_json: '{"text":' }, { type: 'input_json_delta', partial_json: '"hello"}' }]); return end('tool_use') }
  block(1, { type: 'text', text: '' }, [{ type: 'text_delta', text: answered ? 'Tool finished.' : `Reply to: ${ask}` }])
  end('end_turn')
}

export type Play = { tool: string; args: object } | { text: string } | { status: number; times?: number } | { hang: true } | { drop: true } | { calls: { tool: string; args: object }[] } | { think: number }
  /** Long thinking without repetition, then the text or tool call. */
  | { ponder: number; name?: string; text?: string; tool?: string; args?: object }
  /** dropCall: the connection ends after a complete tool call, but before the reply does. cutCall: the output limit ends the reply inside a tool call. badCall: the reply ends normally with half a tool call. cut: the output limit ends plain text. */
  | { dropCall: { tool: string; args: object }; times?: number } | { cutCall: { tool: string; args: object } } | { badCall: { tool: string; args: object } } | { cut: string }
/** Any reply can start late. */
export const late = (ms: number, play: Play): Play => ({ ...play, wait: ms }) as unknown as Play
export const isPlanner = (body: any): boolean => !!body?.tools?.some((t: any) => t.function.name === 'submit_steps')
const begins = (body: any, text: string) => String(body?.messages?.[0]?.content ?? '').startsWith(text)
export const isRescue = (body: any): boolean => begins(body, 'You help in the app Zorqel')
export const isFinal = (body: any): boolean => begins(body, 'You check finished work')
/** A call of the model that does the work. */
export const isQuestions = (body: any): boolean => !!body?.tools?.some((t: any) => t.function?.name === 'submit_questions' || t.name === 'submit_questions')
export const isMain = (body: any): boolean => !!body?.messages && !isQuestions(body) && !isPlanner(body) && !isRescue(body) && !isFinal(body) && !isLesson(body)
export const isLesson = (body: any): boolean => String(body?.messages?.[0]?.content ?? '').startsWith('You write one short note')
export const advice = (a: object = {}): Play => ({ text: JSON.stringify({ cause: 'The loop starts at the wrong index', approach: 'Correct the start of the loop', first_step: 'Open the file and look at the loop', check: 'The first item is counted', ...a }) })
/** Put this in a task to script what the model does, one entry per reply. */
export const script = (...steps: Play[]) => `Please do this. RUN:${JSON.stringify(steps)}`
const refusals = new Map<string, number>()
/** Replies whose thinking can be ended from outside, as llama.cpp does. */
const thinkers = new Map<string, { end: boolean }>()

async function play(res: ServerResponse, steps: any[], messages: any[]): Promise<void> {
  const at = messages.slice(messages.findLastIndex(asks)).filter((m) => m.role === 'assistant').length
  const step = steps[at] ?? { text: 'All done.' }
  if (step.status) {
    const key = JSON.stringify(steps), count = refusals.get(key) ?? 0
    refusals.set(key, count + 1)
    if (count < (step.times ?? Infinity)) return json(res, step.status, { error: { message: 'scripted failure' } })
  }
  if (step.dropCall && step.times) {
    const key = JSON.stringify(steps), count = refusals.get(key) ?? 0
    refusals.set(key, count + 1)
    if (count >= step.times) return perform(res, step.dropCall)
  }
  return perform(res, { ...step, status: undefined })
}

let replies = 0
const sizes = new WeakMap<ServerResponse, number>()
async function perform(res: ServerResponse, step: any): Promise<void> {
  if (step.status) return json(res, step.status, { error: { message: 'scripted failure' } })
  if (step.wait) await sleep(step.wait)
  const id = `chatcmpl-${++replies}`
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
  if (step.reads) for (const processed of step.reads) { res.write(`data: ${JSON.stringify({ id, choices: [], prompt_progress: { total: 100, cache: 0, processed, time_ms: 1 } })}\n\n`); await sleep(350) }
  if (step.think) { for (let i = 0; i < step.think && !res.destroyed; i++) { send({ reasoning_content: 'I wonder about this. '.repeat(20) }); await sleep(20) } }
  // Thinking that says something new each time.
  if (step.ponder) { const me = { end: false }; thinkers.set(id, me); for (let i = 0; i < step.ponder && !res.destroyed && !me.end; i++) { send({ reasoning_content: `IDEA-${step.name ?? 'a'}-${i}: the case after ${i * 13} bytes is safe, because record ${i} has its own checksum. ` }); await sleep(10) }; thinkers.delete(id) }
  const end = (finish: string) => { send({}, finish); res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: sizes.get(res) ?? 100, completion_tokens: 20 } })}\n\n`); res.end('data: [DONE]\n\n') }
  if (step.hang) { send({ content: 'thinking ' }); return }
  const half = step.dropCall ?? step.cutCall ?? step.badCall
  if (half) {
    const args = JSON.stringify(half.args)
    send({ tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: half.tool, arguments: step.dropCall ? args : args.slice(0, -4) } }] })
    if (step.dropCall) { await sleep(20); res.destroy(); return }
    return end(step.cutCall ? 'length' : 'tool_calls')
  }
  if (step.cut) { send({ content: step.cut }); return end('length') }
  if (step.drop) { send({ content: 'half' }); await sleep(20); res.destroy(); return }
  const calls = step.calls ?? (step.tool ? [step] : [])
  if (!calls.length) { send({ content: step.text ?? 'Recovered.' }); return end('stop') }
  send({ reasoning_content: 'Next step.' })
  // Every reply uses the same ids on purpose, as some local servers do.
  calls.forEach((c: any, index: number) => send({ tool_calls: [{ index, id: `call_${index}`, type: 'function', function: { name: c.tool, arguments: JSON.stringify(c.args) } }] }))
  end('tool_calls')
}
