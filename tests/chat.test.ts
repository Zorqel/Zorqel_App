import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { KEY, startFake, type Fake } from './fake-server'
import { makeApp, type TestApp } from './setup'

let fake: Fake, app: TestApp
beforeAll(async () => { fake = await startFake() })
afterAll(() => fake.close())
beforeEach(() => { fake.seen.length = 0; app = makeApp() })
afterEach(() => app.close())
const local = () => app.connect(`${fake.url}/v1`, 'small-model.gguf')
const newChat = (projectId: string | null = null) => app.chats.create({ projectId, modelRef: null }).id
const requests = () => fake.seen.filter((s) => s.method === 'POST')

describe('replies', () => {
  it('streams a reply, stores it, names the chat and counts tokens', async () => {
    const ref = await local(), chat = newChat()
    const m = await app.say(chat, ref, 'Hello there')
    expect(m).toMatchObject({ text: 'Reply to: Hello there', status: 'complete', modelLabel: 'small-model', usage: { input: 60, cacheRead: 40, output: 20, cost: null } })
    expect(app.events.filter((e) => e.type === 'delta').length).toBeGreaterThan(2)
    expect(app.chats.list()[0]!.title).toBe('Hello there')
    expect(requests()[0]!.body).not.toHaveProperty('max_tokens')
  })
  it('sends the earlier conversation', async () => {
    const ref = await local(), chat = newChat()
    await app.say(chat, ref, 'one'); await app.say(chat, ref, 'two')
    expect(requests()[1]!.body.messages.map((m: any) => m.content)).toEqual(['one', 'Reply to: one', 'two'])
  })
  it('separates thinking tags from the answer', async () => {
    expect(await app.say(newChat(), await local(), 'THINKTAG')).toMatchObject({ reasoning: 'deep thought', text: 'the answer' })
  })
  it('stops when asked and keeps the text', async () => {
    const ref = await local(), chat = newChat()
    app.chats.send({ chatId: chat, text: 'SLOW', attachmentIds: [], modelRef: ref })
    await app.waitFor(() => app.events.filter((e) => e.type === 'delta').length > 4)
    expect(() => app.chats.send({ chatId: chat, text: 'again', attachmentIds: [], modelRef: ref })).toThrow(/still being written/)
    app.chats.stop(chat)
    await app.waitFor(() => !app.chats.isRunning(chat))
    const m = app.chats.messages(chat).at(-1)!
    expect(m).toMatchObject({ status: 'stopped', error: null })
    expect(m.text).toMatch(/^word0 word1/)
  })
  it('shows the newest text when a chat is opened while a reply is being written', async () => {
    const ref = await local(), chat = newChat()
    app.chats.send({ chatId: chat, text: 'SLOW', attachmentIds: [], modelRef: ref })
    const pieces = () => app.events.filter((e) => e.type === 'delta')
    await app.waitFor(() => pieces().length > 6)
    let text = ''
    for (const p of pieces()) { expect(p.at).toBe(text.length); text += p.text }
    expect(app.chats.messages(chat).at(-1)!.text).toBe(text)
  })
  it('keeps old versions on retry and edit, and can go back', async () => {
    const ref = await local(), chat = newChat()
    const first = await app.say(chat, ref, 'question')
    app.chats.retry({ messageId: first.id, modelRef: ref })
    await app.waitFor(() => !app.chats.isRunning(chat))
    expect(app.chats.messages(chat)[1]!.versions).toHaveLength(2)
    app.chats.edit({ messageId: app.chats.messages(chat)[0]!.id, text: 'better question', modelRef: ref })
    await app.waitFor(() => !app.chats.isRunning(chat))
    const [user, reply] = app.chats.messages(chat)
    expect([user!.text, user!.versions.length, reply!.text]).toEqual(['better question', 2, 'Reply to: better question'])
    app.chats.selectVersion(user!.versions[0]!)
    expect(app.chats.messages(chat).map((m) => m.text)).toEqual(['question', 'Reply to: question'])
  })
  it('continues in a new chat from any reply, and the old one stays as it is', async () => {
    const ref = await local(), chat = newChat(), file = app.chats.addAttachment({ name: 'a.txt', mime: 'text/plain', kind: 'text', text: 'the file', data: null }).id
    app.chats.send({ chatId: chat, text: 'one', attachmentIds: [file], modelRef: ref })
    await app.waitFor(() => !app.chats.isRunning(chat))
    await app.say(chat, ref, 'two')
    const before = app.chats.messages(chat), next = app.chats.fork(before[1]!.id)
    expect(next).toMatchObject({ title: 'one (continued)', modelRef: ref })
    expect(app.chats.messages(next.id).map((m) => [m.role, m.text, m.attachments.map((x) => x.name)])).toEqual([['user', 'one', ['a.txt']], ['assistant', before[1]!.text, []]])
    await app.say(next.id, ref, 'three')
    expect(JSON.stringify(requests().at(-1)!.body.messages)).toMatch(/the file[\s\S]*one[\s\S]*three/)
    expect(JSON.stringify(requests().at(-1)!.body.messages)).not.toContain('two')
    expect(app.chats.messages(chat)).toEqual(before)
    // Each has files of its own, so deleting one chat takes nothing from the other.
    app.chats.remove(chat)
    expect(app.chats.messages(next.id)[0]!.attachments).toHaveLength(1)
    expect(app.chats.fork(app.chats.messages(next.id)[1]!.id).title).toBe('one (continued)')
  })
  it('switches model in the middle of a conversation', async () => {
    const a = await local(), b = await app.connect(fake.url, 'claude-opus-5-6', 'anthropic', KEY), chat = newChat()
    await app.say(chat, a, 'one')
    const m = await app.say(chat, b, 'two')
    expect(m).toMatchObject({ text: 'Reply to: two', reasoning: 'Let me think.', modelLabel: 'Claude Opus 5.6' })
    expect(requests()[1]!.body.messages).toHaveLength(3)
    expect(app.chats.messages(chat).map((x) => x.modelLabel)).toEqual([null, 'small-model', null, 'Claude Opus 5.6'])
  })
})

describe('errors', () => {
  it.each([
    ['RATE', 'rate_limit', /7 seconds/, ''], ['BALANCE', 'billing', /no credit/, ''], ['TOOLONG', 'context', /too long/, ''], ['CRASH', 'server', /problem right now/, ''],
    ['NOTSTREAM', 'bad_response', /format/, ''], ['DROP', 'dropped', /connection was lost/, 'half an ans'], ['EARLYEND', 'dropped', /connection was lost/, 'half'],
    ['BROKEN', 'bad_response', /could not read/, 'ok so far'], ['MIDERROR', 'rate_limit', /Your server is busy/, 'start']
  ])('%s is explained and partial text is kept', async (ask, code, message, text) => {
    const m = await app.say(newChat(), await local(), ask)
    expect(m).toMatchObject({ status: 'error', text, error: { code } })
    expect(m.error!.message).toMatch(message)
  })
  it('explains an offline server', async () => {
    const other = await startFake()
    const ref = await app.connect(`${other.url}/v1`, 'text-only')
    await other.close()
    expect((await app.say(newChat(), ref, 'hi')).error).toMatchObject({ code: 'offline' })
  })
  it('times out before and during a reply', async () => {
    await app.close()
    app = makeApp({ timeouts: { firstMs: 300, idleMs: 300 } })
    const ref = await local()
    expect((await app.say(newChat(), ref, 'SILENT')).error).toMatchObject({ code: 'timeout', message: expect.stringMatching(/did not start/) })
    expect(await app.say(newChat(), ref, 'HANG')).toMatchObject({ text: 'partial ', error: { code: 'timeout', message: expect.stringMatching(/stopped sending/) } })
  })
  it('never shows or stores the key when a provider repeats it', async () => {
    const bad = 'wrong-secret-value-99'
    const c = await app.connections.save({ name: 'x', type: 'custom', baseUrl: `${fake.url}/v1`, apiKey: bad })
    const t = await app.connections.test(c.id)
    expect(t).toMatchObject({ ok: false, message: expect.stringMatching(/did not accept the API key/) })
    expect(t.message).not.toContain(bad)
    const model = app.connections.addModel({ connectionId: c.id, modelId: 'm' })
    expect((await app.say(newChat(), model.id, 'hi')).error).toMatchObject({ code: 'auth' })
    app.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    for (const f of readdirSync(app.dir)) expect(readFileSync(path.join(app.dir, f)).includes(bad), f).toBe(false)
    expect(JSON.stringify(app.events)).not.toContain(bad)
  })
  it('explains Anthropic errors and refusals', async () => {
    const ref = await app.connect(fake.url, 'claude-opus-5-6', 'anthropic', KEY)
    expect((await app.say(newChat(), ref, 'REFUSE')).error).toMatchObject({ code: 'refused', detail: 'Not this one.' })
    expect((await app.say(newChat(), ref, 'CRASH')).error).toMatchObject({ code: 'server' })
    expect(await app.say(newChat(), ref, 'DROP')).toMatchObject({ text: 'half', error: { code: 'dropped' } })
  })
})

describe('tools', () => {
  const server = path.resolve('tests/mcp-server.mjs'), server_ = server
  const addServer = async (secrets?: Record<string, string>) => {
    const s = await app.mcp.save({ name: 'test', transport: 'stdio', command: process.execPath, args: [server], url: '', secrets })
    await app.mcp.setEnabled(s.id, true)
    expect((await app.mcp.list())[0]).toMatchObject({ state: 'ready', tools: [{ name: 'echo' }, { name: 'shout' }] })
    return s
  }
  const answer = (decision: 'once' | 'always' | 'deny') => app.onEvent((e) => { if (e.type === 'approval') setTimeout(() => app.chats.replyToApproval(e.request.id, decision)) })
  const asked = () => app.events.filter((e) => e.type === 'approval').length

  it('asks first, runs the tool, and returns the signature unchanged', async () => {
    process.env.SHOULD_NOT_LEAK = 'oops'
    await addServer({ TEST_SECRET: 'abc' }); answer('once')
    const m = await app.say(newChat(), await local(), 'TOOL')
    expect(m.text).toBe('Tool said: echo hello secret=abc leaked=none')
    expect(m.tools[0]).toMatchObject({ tool: 'echo', status: 'done' })
    expect(m.usage, 'two requests in all, and the size of the last one').toMatchObject({ output: 40, context: 120 })
    const sent = requests().at(-1)!.body.messages.at(-2)
    expect(sent.tool_calls[0]).toMatchObject({ extra_content: { google: { thought_signature: 'SIG' } }, function: { arguments: '{"text":"hello"}' } })
    expect(sent.reasoning_content).toBe('I should use a tool.')
    expect(JSON.stringify(await app.mcp.list())).not.toContain('abc')
  })
  it('does not run a denied tool', async () => {
    const log = path.join(app.dir, 'calls')
    await addServer({ CALL_LOG: log }); answer('deny')
    const m = await app.say(newChat(), await local(), 'TOOL')
    expect(m.tools[0]!.status).toBe('denied')
    expect(readdirSync(app.dir)).not.toContain('calls')
  })
  it('asks every time after "once", and never again for any tool of the server after "always", until the user takes it back or changes the server', async () => {
    await addServer(); const ref = await local()
    let decision: 'once' | 'always' = 'once'
    app.onEvent((e) => { if (e.type === 'approval') setTimeout(() => app.chats.replyToApproval(e.request.id, decision)) })
    const chat = newChat()
    await app.say(chat, ref, 'TOOL'); decision = 'always'; await app.say(chat, ref, 'TOOL'); await app.say(chat, ref, 'TOOL')
    expect(asked()).toBe(2)
    await app.say(newChat(), ref, 'TOOL')
    expect(asked(), 'also in other chats').toBe(2)
    expect((await app.say(newChat(), ref, 'TOOL SHOUT')).text).toBe('Tool said: HELLO')
    expect(asked(), 'also for its other tools').toBe(2)
    const [server] = await app.mcp.list()
    expect(server!.mode).toBe('always')
    app.mcp.permit(server!.id, 'ask', chat)
    decision = 'once'
    await app.say(chat, ref, 'TOOL')
    expect(asked()).toBe(3)
    app.mcp.permit(server!.id, 'always', chat)
    await app.mcp.save({ id: server!.id, name: 'test', transport: 'stdio', command: process.execPath, args: [server_, 'changed'], url: '' })
    expect((await app.mcp.list())[0]!.mode, 'it may be another program now').toBe('ask')
  })
  it('can allow a server for one chat only, also before the chat exists', async () => {
    const s = await addServer(); answer('deny')
    const ref = await local()
    app.mcp.permit(s.id, 'here', 'new-chat')
    const chat = app.chats.create({ projectId: null, modelRef: null, adopt: true }).id
    expect((await app.say(chat, ref, 'TOOL')).tools[0]!.status).toBe('done')
    expect(asked()).toBe(0)
    expect((await app.say(app.chats.create({ projectId: null, modelRef: null, adopt: true }).id, ref, 'TOOL')).tools[0]!.status).toBe('denied')
    expect(asked()).toBe(1)
  })
  it('answers a waiting question when the user allows the server elsewhere', async () => {
    const s = await addServer(), chat = newChat()
    app.chats.send({ chatId: chat, text: 'TOOL', attachmentIds: [], modelRef: await local() })
    await app.waitFor(() => asked() === 1)
    app.mcp.permit(s.id, 'always', 'other')
    app.chats.recheck()
    await app.waitFor(() => !app.chats.isRunning(chat))
    expect(app.chats.messages(chat).at(-1)!.tools[0]!.status).toBe('done')
  })
  it('shows the speed while it writes, and keeps how long the reply took', async () => {
    const chat = newChat(), ref = await local()
    app.chats.send({ chatId: chat, text: 'SLOW', attachmentIds: [], modelRef: ref })
    const speeds = () => app.events.flatMap((e) => (e.type === 'speed' && e.id === chat ? [e.speed] : []))
    await app.waitFor(() => speeds().some((s) => s?.phase === 'writing' && s.perSecond !== null))
    expect(speeds()[0]).toMatchObject({ phase: 'reading', perSecond: null })
    // One word every 25 ms or a little more.
    const seen = speeds().findLast((s) => s?.perSecond)!.perSecond!
    expect(seen).toBeGreaterThan(10); expect(seen).toBeLessThan(80)
    app.chats.stop(chat)
    await app.waitFor(() => !app.chats.isRunning(chat))
    expect(speeds().at(-1)).toBeNull()
    expect(app.chats.messages(chat).at(-1)!.timing!.ms).toBeGreaterThan(200)
  })
  it('stops a model that never finishes using tools', async () => {
    await addServer(); answer('always')
    const m = await app.say(newChat(), await local(), 'LOOP')
    expect(m).toMatchObject({ status: 'error', error: { code: 'tool_limit' } })
    expect(m.tools).toHaveLength(12)
  })
  it('never runs cut-off or invalid tool calls', async () => {
    await addServer(); answer('once')
    const ref = await local()
    expect(await app.say(newChat(), ref, 'CUT')).toMatchObject({ tools: [], error: { code: 'cut_off' } })
    expect((await app.say(newChat(), ref, 'BADARGS')).tools[0]).toMatchObject({ status: 'failed', output: expect.stringMatching(/not valid JSON/) })
    expect(asked()).toBe(0)
  })
  it('stopping while a tool waits for approval denies it', async () => {
    await addServer(); const chat = newChat()
    app.chats.send({ chatId: chat, text: 'TOOL', attachmentIds: [], modelRef: await local() })
    await app.waitFor(() => asked() === 1)
    app.chats.stop(chat)
    await app.waitFor(() => !app.chats.isRunning(chat))
    expect(app.chats.messages(chat).at(-1)).toMatchObject({ status: 'stopped', tools: [{ status: 'denied' }] })
  })
  it('works with Anthropic, keeping signed thinking in the loop and dropping it later', async () => {
    await addServer(); answer('once')
    const ref = await app.connect(fake.url, 'claude-opus-5-6', 'anthropic', KEY), chat = newChat()
    expect((await app.say(chat, ref, 'TOOL')).text).toBe('Tool finished.')
    expect(requests()[1]!.body.messages[1].content[0]).toMatchObject({ type: 'thinking', signature: 'SIGNED' })
    await app.say(chat, ref, 'next')
    const history = JSON.stringify(requests()[2]!.body.messages)
    expect(history).toContain('tool_result'); expect(history).not.toContain('SIGNED')
  })
  it('sends only plain text to a different model, or when tools are off', async () => {
    const s = await addServer(); answer('once')
    const ref = await local(), chat = newChat()
    await app.say(chat, ref, 'TOOL')
    await app.say(chat, await app.connect(fake.url, 'claude-opus-5-6', 'anthropic', KEY), 'next')
    expect(JSON.stringify(requests().at(-1)!.body.messages)).not.toContain('tool_use')
    await app.mcp.setEnabled(s.id, false)
    await app.say(chat, ref, 'more')
    expect(JSON.stringify(requests().at(-1)!.body.messages)).not.toContain('tool_calls')
  })
  it('explains a tool server that cannot start', async () => {
    const s = await app.mcp.save({ name: 'bad', transport: 'stdio', command: 'no-such-program-zq', args: [], url: '' })
    await app.mcp.setEnabled(s.id, true)
    expect((await app.mcp.list())[0]).toMatchObject({ state: 'error', error: expect.stringMatching(/Could not connect/) })
  })
})

describe('attachments and projects', () => {
  it('sends file text and images, and refuses images the model cannot read', async () => {
    const ref = await local(), text = app.connections.models().find((m) => m.modelId === 'text-only')!.id
    const file = app.chats.addAttachment({ name: 'a.ts', mime: 'text/plain', kind: 'text', text: 'let a = 1', data: null })
    const image = app.chats.addAttachment({ name: 'p.png', mime: 'image/png', kind: 'image', text: null, data: new Uint8Array([1, 2, 3]) })
    const chat = newChat()
    await app.say(chat, ref, 'look', [file.id, image.id])
    const content = requests()[0]!.body.messages[0].content
    expect(content[0].image_url.url).toBe('data:image/png;base64,AQID')
    expect(content[1].text).toContain('let a = 1')
    expect((await app.say(chat, text, 'and now')).error).toMatchObject({ code: 'unsupported' })
    expect(requests()).toHaveLength(1)
  })
  it('explains scans, empty files and bad images', () => {
    const add = (o: object) => () => app.chats.addAttachment({ name: 'f', mime: '', kind: 'text', text: null, data: null, ...o } as never)
    expect(add({ kind: 'pdf', text: ' ' })).toThrow(/may be a scan/)
    expect(add({ text: '' })).toThrow(/empty/)
    expect(add({ kind: 'image', mime: 'image/bmp', data: new Uint8Array(1) })).toThrow(/PNG/)
  })
  it('uses project instructions and files, and keeps chats when a project is deleted', async () => {
    const p = app.chats.saveProject({ name: 'P', instructions: 'Answer in Dutch.' })
    app.chats.addProjectFile({ projectId: p.id, name: 'n.md', text: 'the sky is green' })
    const chat = newChat(p.id), ref = await local()
    await app.say(chat, ref, 'hi')
    expect(requests()[0]!.body.messages[0]).toMatchObject({ role: 'system', content: expect.stringMatching(/Dutch[\s\S]*green/) })
    app.chats.removeProject(p.id)
    expect(app.chats.list()[0]).toMatchObject({ id: chat, projectId: null })
    await app.say(chat, ref, 'again')
    expect(requests()[1]!.body.messages[0].role).toBe('user')
  })
})

describe('history', () => {
  it('searches titles and text, including symbols', async () => {
    const ref = await local(), chat = newChat()
    await app.say(chat, ref, 'the quick brown fox "x" 100%')
    app.chats.update({ id: chat, title: 'Animals' })
    for (const q of ['quick bro', 'animals', '"x"', '100%']) expect(app.chats.search(q).map((h) => h.chat.id), q).toEqual([chat])
    for (const q of ['zebra', '', '*', '"', '%', 'NOT (']) expect(app.chats.search(q), q).toEqual([])
  })
  it('exports, pins and fully deletes', async () => {
    const ref = await local(), chat = newChat(), other = newChat()
    const file = app.chats.addAttachment({ name: 'a.txt', mime: '', kind: 'text', text: 'uniquesecretword', data: null })
    await app.say(chat, ref, 'hello', [file.id])
    expect(app.chats.toMarkdown(chat)).toMatch(/# hello[\s\S]*## You[\s\S]*a\.txt[\s\S]*## small-model\n\nReply to:/)
    app.chats.update({ id: other, pinned: true })
    expect(app.chats.list()[0]!.id).toBe(other)
    app.chats.remove(chat)
    expect(app.chats.search('hello')).toEqual([])
    app.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    expect(readFileSync(path.join(app.dir, 'zorqel.db')).includes('uniquesecretword')).toBe(false)
  })
  it('survives a restart and marks an interrupted reply', async () => {
    const ref = await local(), chat = newChat()
    await app.say(chat, ref, 'remember me')
    app.db.run("UPDATE messages SET status = 'streaming' WHERE role = 'assistant'")
    const { dir } = app
    await app.close(false)
    app = makeApp({ dir })
    expect(app.chats.messages(chat).map((m) => [m.text, m.status])).toEqual([['remember me', 'complete'], ['Reply to: remember me', 'stopped']])
    expect((await app.say(chat, ref, 'still there')).status).toBe('complete')
  })
})
