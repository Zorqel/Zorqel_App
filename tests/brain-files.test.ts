import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Play } from './fake-server'
import { brainKit, say } from './brain-kit'

let k: Awaited<ReturnType<typeof brainKit>>
beforeAll(async () => { k = await brainKit('files') })
afterEach(async (ctx) => { await k.after(ctx.task.result?.state === 'fail', ctx.task.name) })
afterAll(() => k.close())

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const picture = (name = 'my logo.png') => k.app.chats.addAttachment({ name, mime: 'image/png', kind: 'image', text: null, data: new Uint8Array(PNG) }).id
const text = (name: string, body: string) => k.app.chats.addAttachment({ name, mime: 'text/plain', kind: 'text', text: body, data: null }).id
const start = (projectId: string, attachmentIds: string[], modelRef = k.main) => k.brain.start({ projectId, modelRef, text: 'Use these files.', attachmentIds }).id
const sees = (images: 'yes' | 'no') => { const m = k.app.connections.model(k.main); k.app.connections.updateModel({ id: k.main, tools: m.tools, images, reasoning: m.reasoning, contextSize: m.contextSize, priceIn: m.priceIn, priceOut: m.priceOut }) }
const pictures = (body: any) => body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((c: any) => c.type === 'image_url').length

describe('files that the user attaches to a task', () => {
  it('reach the model with the message, pictures too, and stay for the whole task', async () => {
    sees('yes')
    const p = k.project({})
    k.plays({ tool: 'get_file', args: { url: 'attachment:my logo.png', path: 'images/logo.png' } } as Play, say('Done.'), say('Still here.'))
    const id = start(p.id, [text('rules.txt', 'The shop is called Rainy Day.'), picture()])
    await k.ended(id)
    const first = k.toMain()[0], said = JSON.stringify(first.messages)
    expect(said).toContain('The shop is called Rainy Day.')
    expect(said).toContain('Use these files.')
    expect(pictures(first)).toBe(1)
    // The model puts the picture into the project, and nothing was asked on the internet.
    expect(readFileSync(path.join(p.folder, 'images/logo.png')).equals(PNG)).toBe(true)
    expect(existsSync(path.join(p.folder, 'SOURCES.md'))).toBe(false)
    expect(k.brain.steps(id)[0]).toMatchObject({ kind: 'user', text: 'Use these files.', files: [{ name: 'rules.txt', kind: 'text' }, { name: 'my logo.png', kind: 'image' }] })
    k.brain.send({ taskId: id, modelRef: k.main, text: 'And now?' })
    await k.ended(id)
    expect(pictures(k.toMain().at(-1)), 'also in a follow-up').toBe(1)
    expect(k.task(id).title).toBe('Use these files.')
    await k.brain.undo({ taskId: id, files: null, force: [] })
    await k.brain.removeTask(id)
    expect(k.app.db.all("SELECT id FROM attachments WHERE message_id = ?", `task:${id}`)).toEqual([])
  })

  it('are cut when they are too long, and a model without eyes is told so', async () => {
    sees('no')
    k.plays(say('I cannot see the picture.'))
    const id = start(k.project({}).id, [text('long.txt', `BEGIN ${'x'.repeat(400_000)} END`), picture('a.png')])
    await k.ended(id)
    const first = k.toMain()[0], said = JSON.stringify(first.messages)
    expect(pictures(first)).toBe(0)
    expect(said).toContain('You cannot see these pictures')
    expect(said).toContain('BEGIN x')
    expect(said).toMatch(/Zorqel cut \d+ more characters/)
    expect(said.length).toBeLessThan(260_000)
    expect(k.brain.steps(id).some((s) => s.kind === 'note' && s.text.includes('does not see the attached picture'))).toBe(true)
    sees('yes')
  })

  it('belong to their task only', async () => {
    const other = picture('secret.png'), one = start(k.project({}).id, [other])
    await k.ended(one)
    k.plays({ tool: 'get_file', args: { url: 'attachment:secret.png', path: 'x.png' } } as Play, say('Done.'))
    const p = k.project({}), two = k.brain.start({ projectId: p.id, modelRef: k.main, text: `Look: [Attached picture ${other}: "secret.png"]`, attachmentIds: [other] }).id
    await k.ended(two)
    expect([pictures(k.toMain().at(-1)), p.has('x.png')]).toEqual([0, false])
    expect(k.brain.steps(two)[0]).toEqual(expect.not.objectContaining({ files: expect.anything() }))
  })
})
