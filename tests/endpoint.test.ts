import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ModelEndpoint, type CallRights } from '../src/main/brain/endpoint'
import type { GatewayEvent, GatewayRequest } from '../src/main/gateway'
import { ModelError } from '../src/main/providers/common'

let endpoint: ModelEndpoint, url: string, token: string, asked: GatewayRequest[], outcomes: string[]
let answer: () => AsyncGenerator<GatewayEvent>, rights: Partial<CallRights>, denied: Error | null
const usage = { input: 10, output: 5, cost: null }
const says = (text: string, calls: { id: string; name: string; args: string }[] = [], wire: unknown = {}) => async function* (): AsyncGenerator<GatewayEvent> { if (text) yield { type: 'text', text }; yield { type: 'done', calls, usage, cutOff: false, wire } }
const post = (body: object, headers: Record<string, string> = {}) => fetch(`${url}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-session-id': 's1', ...headers }, body: JSON.stringify({ stream: true, model: 'other-model', messages: [{ role: 'user', content: 'hi' }], ...body }) })

beforeEach(async () => {
  asked = []; outcomes = []; rights = {}; denied = null; answer = says('hello')
  endpoint = new ModelEndpoint((r) => { asked.push(r); return answer() }, (session) => {
    if (denied) throw denied
    return session === 's1' ? { modelRef: 'chosen', cloud: false, anthropic: false, signal: new AbortController().signal, done: (d) => outcomes.push(d.outcome), failed: () => {}, ...rights } : null
  });
  ({ url, token } = await endpoint.start())
})
afterEach(() => endpoint.stop())

describe('local model endpoint', () => {
  it('needs the password, listens only on this device and serves nothing else', async () => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/)
    expect((await post({}, { authorization: 'Bearer wrong' })).status).toBe(401)
    expect((await fetch(`${url}/models`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(404)
    expect((await post({}, { 'x-session-id': 'unknown' })).status).toBe(400)
    expect((await post({ stream: false })).status).toBe(400)
    expect(asked).toHaveLength(0)
  })

  it('uses the model chosen in Zorqel, whatever the request says', async () => {
    expect(await (await post({})).text()).toContain('"content":"hello"')
    expect(asked[0]!.modelRef).toBe('chosen')
    expect(outcomes).toEqual(['ok'])
  })

  it('checks the rules on every call', async () => {
    await (await post({})).text()
    denied = new Error('local only')
    const r = await post({})
    expect([r.status, await r.text()]).toEqual([400, expect.stringContaining('local only')])
    expect(asked).toHaveLength(1)
  })

  it('removes secrets for cloud models only', async () => {
    const messages = [{ role: 'user', content: 'go' }, { role: 'assistant', content: null, tool_calls: [{ id: 'a', function: { name: 'read', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'a', content: 'key sk-abcdefghijklmnopqrstuvwx' }]
    await (await post({ messages })).text()
    rights = { cloud: true }
    await (await post({ messages })).text()
    expect(JSON.stringify(asked[0])).toContain('sk-abc')
    expect(JSON.stringify(asked[1])).not.toContain('sk-abc')
  })

  it('gives each tool call its own id and sends the provider\'s signature back', async () => {
    answer = says('', [{ id: 'call_0', name: 'read', args: '{"path":"a"}' }], { tool_calls: [{ id: 'call_0', extra_content: { google: { thought_signature: 'SIG' } } }] })
    const ids = await Promise.all([1, 2].map(async () => /"id":"(call_0_\w+)"/.exec(await (await post({})).text())![1]!))
    expect(ids[0]).not.toBe(ids[1])
    await (await post({ messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', tool_calls: [{ id: ids[0], function: { name: 'read', arguments: '{"path":"a"}' } }] }, { role: 'tool', tool_call_id: ids[0], content: 'r' }] })).text()
    expect(asked.at(-1)!.turns[1]).toMatchObject({ role: 'assistant', wire: { tool_calls: [{ id: ids[0], extra_content: { google: { thought_signature: 'SIG' } } }] } })
    expect(asked.at(-1)!.turns[2]).toMatchObject({ role: 'tool', results: [{ id: ids[0], name: 'read', text: 'r' }] })
  })

  it('leaves out old Claude reasoning, and keeps it inside the current tool loop', async () => {
    rights = { anthropic: true }
    const wire = [{ type: 'thinking', signature: 'S' }, { type: 'tool_use', id: 'toolu_0123456789abcdef', name: 'read', input: {} }]
    answer = says('', [{ id: 'toolu_0123456789abcdef', name: 'read', args: '{}' }], wire)
    await (await post({})).text()
    const loop = [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', tool_calls: [{ id: 'toolu_0123456789abcdef', function: { name: 'read', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'toolu_0123456789abcdef', content: 'r' }]
    await (await post({ messages: loop })).text()
    expect((asked.at(-1)!.turns[1] as any).wire).toEqual(wire)
    await (await post({ messages: [...loop, { role: 'user', content: 'next' }] })).text()
    expect((asked.at(-1)!.turns[1] as any).wire).toEqual([wire[1]])
  })

  it('allows three retries of a passing problem, then ends', async () => {
    answer = async function* () { throw new ModelError('server', 'busy') }
    const codes = []
    for (let i = 0; i < 4; i++) codes.push((await post({})).status)
    expect(codes).toEqual([503, 503, 503, 400])
    answer = async function* () { throw new ModelError('auth', 'bad key') }
    expect((await post({})).status).toBe(400)
  })

  it('stops the model when the engine hangs up', async () => {
    let aborted = false
    const stopping = new ModelEndpoint((_r, signal) => (async function* () { yield { type: 'text' as const, text: 'a' }; await new Promise((r) => signal.addEventListener('abort', r)); aborted = true })(), () => ({ modelRef: 'm', cloud: false, anthropic: false, signal: new AbortController().signal, done: () => {}, failed: () => {} }))
    const s = await stopping.start(), c = new AbortController()
    await fetch(`${s.url}/chat/completions`, { method: 'POST', signal: c.signal, headers: { authorization: `Bearer ${s.token}`, 'x-session-id': 'x' }, body: '{"stream":true,"messages":[{"role":"user","content":"x"}]}' })
    c.abort()
    await expect.poll(() => aborted).toBe(true)
    stopping.stop()
  })
})
