import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { brainKit, say } from './brain-kit'

// Models often send several steps in one reply. One that is refused must not take the others down.
let k: Awaited<ReturnType<typeof brainKit>>
beforeAll(async () => { k = await brainKit('parallel') })
afterEach(async (ctx) => k.after(ctx.task.result?.state === 'fail', ctx.task.name))
afterAll(async () => k.close())
const glob = (pattern: string) => ({ tool: 'glob', args: { pattern } }), write = (path: string) => ({ tool: 'write', args: { path, content: 'x' } })

/** Zorqel never lets a model read this file. */
const secret = { tool: 'read', args: { path: '.npmrc' } }
it('goes on when one of several steps at once is refused', async () => {
  for (const calls of [[secret, glob('**/*.md'), glob('**/*.py')], [glob('**/*.md'), secret, glob('**/*.py')], [glob('**/*.md'), glob('**/*.py'), secret]]) {
    k.plays({ calls }, write('a.py'), say('Done.'))
    const p = k.project({ 'old.py': '1', '.npmrc': 'topsecret' }), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Go.' })
    await k.ended(id)
    expect.soft(k.tools(id).slice(0, 3).map((t) => `${t.tool} ${t.status}`).sort()).toEqual(['glob done', 'glob done', 'read denied'])
    expect.soft(JSON.stringify(k.toMain()[1]?.messages)).toMatch(/old\.py.*usually hold passwords|usually hold passwords.*old\.py/)
    expect.soft(JSON.stringify(k.toMain())).not.toContain('topsecret')
    k.fake.seen.length = 0
    expect.soft([k.task(id).state, p.has('a.py')]).toEqual(['done', true])
  }
})

it('tells the model the reason for each of several refused steps', async () => {
  k.plays({ calls: [secret, glob('*'), { tool: 'shell', args: { command: 'echo x > three.txt', description: 'd', background: true } }] }, { hang: true })
  const p = k.project({ '.npmrc': 'x' }), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Go.' })
  await k.app.waitFor(() => k.toMain().length === 2, 15_000)
  const results = k.toMain()[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => String(m.content))
  expect(results.map((r: string) => [r.includes('usually hold passwords'), r.includes('Background commands')])).toEqual([[true, false], [false, false], [false, true]])
  expect(k.task(id).state).toBe('running')
})

it('goes on when the user denies one of several steps and allows the others', async () => {
  k.plays({ calls: [write('no.py'), write('yes.py'), glob('*')] }, say('Done.'))
  const p = k.project({})
  k.brain.updateProject({ id: p.id, edits: 'ask' })
  const { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Write two files.' })
  const card = (name: string) => k.tools(id).find((t) => t.target === name && t.ask)
  await k.app.waitFor(() => !!card('no.py') && !!card('yes.py'), 15_000)
  k.brain.reply({ id: card('no.py')!.ask!.id, decision: 'deny', note: 'not this one' })
  await new Promise((r) => setTimeout(r, 300))
  k.brain.reply({ id: card('yes.py')!.ask!.id, decision: 'once' })
  await k.ended(id)
  expect([k.task(id).state, p.has('no.py'), p.has('yes.py')]).toEqual(['done', false, true])
  expect(JSON.stringify(k.toMain()[1].messages)).toContain('not this one')
})

it('is not confused by a tool that does not exist or half a set of steps', async () => {
  k.plays({ calls: [secret, { tool: 'nonsense', args: {} }, { tool: 'read', args: { path: 'missing.txt' } }] }, { hang: true })
  const p = k.project({ '.npmrc': 'x' }), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Go.' })
  await k.app.waitFor(() => k.toMain().length >= 2, 15_000)
  expect(k.task(id).state).toBe('running')
})

it('runs tools of tool servers together with others, and gives the model their results', async () => {
  const real = k.app.mcp.tools.bind(k.app.mcp), called: string[] = []
  const tool = (name: string) => ({ name: `Files__${name}`, toolName: name, serverName: 'Files', serverId: 'f', web: false, description: '', schema: { type: 'object' } })
  k.app.mcp.tools = () => [tool('list_directory'), tool('write_file')]
  k.app.mcp.isAllowed = () => true
  k.app.mcp.call = async (t) => { called.push(t.toolName); return { text: 'LISTED', failed: false } }
  k.plays({ calls: [{ tool: 'Files__list_directory', args: { path: '.' } }, { tool: 'Files__write_file', args: { path: 'a.py' } }, glob('**/*.md')] }, { hang: true })
  const p = k.project({}), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Go.' })
  await k.app.waitFor(() => k.toMain().length === 2, 15_000)
  k.app.mcp.tools = real
  expect(called.sort()).toEqual(['list_directory', 'write_file'])
  expect(k.tools(id).map((t) => `${t.target} ${t.status}`)).toEqual(['list_directory done', 'write_file done', '**/*.md done'])
  expect(JSON.stringify(k.toMain()[1].messages)).toContain('LISTED')
})

it('never freezes when several edits of the same file come at once and one cannot work', async () => {
  const edit = (oldString: string) => ({ tool: 'edit', args: { path: 'a.md', oldString, newString: `${oldString}!` } })
  k.plays({ calls: [edit('one'), edit('missing'), edit('two'), edit('three')] }, say('Done.'))
  const p = k.project({ 'a.md': 'one\ntwo\nthree\n' }), { id } = k.brain.start({ projectId: p.id, modelRef: k.main, text: 'Go.' })
  await k.ended(id)
  expect(k.tools(id).map((t) => t.status)).toEqual(['done', 'failed', 'done', 'done'])
  expect(p.read('a.md')).toBe('one!\ntwo!\nthree!\n')
  expect(JSON.stringify(k.toMain()[1].messages)).toContain('is not in a.md')
})

it('never freezes when the user refuses several edits of the same file', async () => {
  k.plays({ calls: [write('one.py'), write('one.py')] }, say('Done.'))
  const q = k.project({})
  k.brain.updateProject({ id: q.id, edits: 'ask' })
  const other = k.brain.start({ projectId: q.id, modelRef: k.main, text: 'Go.' })
  const seen = new Set<string>(), next = () => k.tools(other.id).find((t) => t.ask && !seen.has(t.ask.id))
  for (let n = 0; n < 2; n++) { await k.app.waitFor(() => !!next(), 6_000); const { id } = next()!.ask!; seen.add(id); k.brain.reply({ id, decision: 'deny' }) }
  await k.ended(other.id)
  expect([k.task(other.id).state, q.has('one.py')]).toEqual(['done', false])
})
