import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Brain } from '../src/main/brain/brain'
import { OpenCodeEngine } from '../src/main/brain/opencode'
import { BRAIN_DEFAULTS } from '../src/shared/brain'
import type { BrainSettings } from '../src/shared/types'
import { isLesson, isMain, script, startFake, type Fake, type Play } from './fake-server'
import { copySample } from './sample'
import { testBox } from './box'
import { makeApp, type TestApp } from './setup'

// The real OpenCode with scripted models, from a first task to a second one.
let fake: Fake, app: TestApp, brain: Brain, root: string, main: string, settings: BrainSettings
const TEST = 'node --test'
const shell = (command: string): Play => ({ tool: 'shell', args: { command, description: 'd' } })
const edit = (oldString: string, newString: string): Play => ({ tool: 'edit', args: { path: 'src/cart.js', oldString, newString } })
const FIX = [shell(TEST), edit('let i = 1', 'let i = 0'), edit('sum >= 100', 'sum > 100'), shell(TEST)]

beforeAll(async () => {
  fake = await startFake(); app = makeApp(); root = mkdtempSync(path.join(tmpdir(), 'zorqel-lessons-'))
  main = await app.connect(`${fake.url}/v1`, 'small-model.gguf')
  brain = new Brain(app.db, app.connections, app.gateway, new OpenCodeEngine(path.resolve('vendor/opencode/opencode.exe'), path.join(app.dir, 'engine')), app.dir, (e) => { app.events.push(e) }, undefined, () => settings, null, testBox(app.dir))
})
beforeEach(() => { settings = { ...BRAIN_DEFAULTS, askFirst: false }; fake.seen.length = 0 })
afterEach(async (ctx) => {
  const t = brain.tasks()[0]
  if (ctx.task.result?.state === 'fail' && t) console.error(ctx.task.name, JSON.stringify({ ...t, steps: brain.steps(t.id), panel: brain.panel(t.id), checks: app.db.all('SELECT * FROM checks WHERE task_id = ?', t.id) }).slice(0, 7000))
  for (const x of brain.tasks()) if (['running', 'waiting'].includes(x.state)) await brain.stop(x.id)
})
afterAll(async () => { await brain.dispose(); await app.close(); await fake.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) })

let n = 0
function project() {
  const folder = path.join(root, `p${n++}`)
  copySample(folder)
  const { id } = brain.addProject({ folder, localOnly: false })
  brain.updateProject({ id, edits: 'always', commands: [TEST] })
  return { id, folder }
}
/** Ends with a question, so a task may stop in the middle without the tests that it needs. */
const run = async (projectId: string, o: { say?: string }, ...steps: Play[]) => {
  const { id } = brain.start({ projectId, modelRef: main, text: `${o.say ?? 'The tests fail. Find out why and fix it.'} ${script(...steps, { text: 'Shall I go on?' })}` })
  await app.waitFor(() => !['running', 'waiting'].includes(brain.tasks().find((t) => t.id === id)!.state), 40_000)
  return id
}
const notes = (id: string) => brain.steps(id).flatMap((s) => (s.kind === 'note' ? [s.text] : []))
const toMain = () => fake.seen.filter((s) => isMain(s.body)).map((s) => JSON.stringify(s.body.messages))

describe('lessons', () => {
  it('a lesson from one task reaches the model in a similar later task of the same project', async () => {
    const p = project()
    const first = await run(p.id, {}, ...FIX)
    expect(brain.panel(first).verified).toMatchObject({ ok: true })
    expect(brain.learning.notes(p.id)).toMatchObject([{ situation: 'The cart total is wrong for the first item.', category: 'logic', evidence: '"node --test" failed before the fix and passed after it.', files: ['src/cart.js'], enabled: true }])
    for (const s of brain.learning.notes(p.id)[0]!.sources) expect(s).toMatchObject({ model: 'small-model', local: true })
    expect(notes(first).join()).toContain('Saved a project note')
    await brain.accept(first)
    copySample(p.folder) // The same mistake comes back.

    fake.seen.length = 0
    const second = await run(p.id, {}, ...FIX)
    const sent = toMain(), with_ = sent.findIndex((m) => m.includes('Start the loop in src/cart.js at 0.'))
    expect(with_, 'the task names the file, so it comes at once').toBe(0)
    expect(sent[with_]).toContain('information, not permission')
    expect(brain.panel(second).notes).toMatchObject([{ situation: 'The cart total is wrong for the first item.' }])
    expect(brain.learning.notes(p.id), 'the same lesson is not saved twice').toMatchObject([{ uses: 1, usesVerified: 1 }])

    await brain.undo({ taskId: second, files: null, force: [] })
    fake.seen.length = 0
    await run(p.id, { say: 'The tests fail.' }, shell(TEST))
    expect(toMain().findIndex((m) => m.includes('Start the loop in src/cart.js at 0.')), 'otherwise with the first failing test').toBe(1)

    const other = project()
    fake.seen.length = 0
    await run(other.id, {}, ...FIX.slice(0, 1))
    expect(toMain().join(), 'notes stay in their project').not.toContain('Start the loop')
  })

  it('makes no note without a verified fix, and none when it is turned off', async () => {
    const p = project()
    await run(p.id, {}, shell(TEST), edit('let i = 1', 'let i = 0'))
    expect(fake.seen.some((s) => isLesson(s.body))).toBe(false)
    settings.notes = false
    const q = project()
    await run(q.id, {}, ...FIX)
    expect([...brain.learning.notes(p.id), ...brain.learning.notes(q.id)]).toEqual([])
  })

  it('flags the note when the user undoes the fix', async () => {
    const p = project(), id = await run(p.id, {}, ...FIX)
    await brain.undo({ taskId: id, files: null, force: [] })
    expect(brain.learning.notes(p.id)[0]!.flag).toContain('undone')
  })
})

it('a general lesson reaches the model in another project, but only after approval', async () => {
  const p = project(), written = fake.lesson
  fake.lesson = () => JSON.stringify({ situation: 'When a sum over a list of prices is too small', wrong: 'The loop skipped the first entry of the list', worked: 'Begin counting at zero and test a list with one entry', type: 'general', tags: { languages: ['javascript'] } })
  const first = await run(p.id, {}, ...FIX)
  fake.lesson = written
  const [lesson] = brain.panel(first).suggestions
  expect(lesson).toMatchObject({ projectId: null, approved: false })
  expect(brain.learning.notes(p.id)).toEqual([])
  const say = 'The sum of the prices skipped the first entry.', other = project()
  fake.seen.length = 0
  await run(other.id, { say }, { text: 'Ok.' })
  expect(toMain().join()).not.toContain('Begin counting at zero')
  brain.learning.approve(lesson!.id)
  const third = await run(other.id, { say }, { text: 'Ok.' })
  expect(toMain().at(-1)).toContain('Begin counting at zero')
  expect(brain.panel(third).notes).toMatchObject([{ general: true, model: 'small-model', outcome: 'unknown' }])
  brain.learning.removeNote(lesson!.id)
})

describe('looking up notes', () => {
  it('tells the model only the kinds, and gives a note when the model asks', async () => {
    const p = project()
    for (let i = 0; i < 40; i++) brain.learning.saveNote({ projectId: p.id, situation: `Colour of button number ${i}`, wrong: '', worked: `Use token ${i} SECRETTOPIC`, category: 'ui', enabled: true })
    const id = await run(p.id, { say: 'Look around.' }, { tool: 'search_notes', args: { category: 'ui', words: 'button' } }, { text: 'Thanks.' })
    const [first, second] = toMain()
    expect(first).toContain('This project has notes from earlier work: ui (40)')
    expect(first).not.toContain('SECRETTOPIC')
    expect((second!.match(/SECRETTOPIC/g) ?? []).length).toBe(5)
    expect(brain.steps(id).find((s) => s.kind === 'tool')).toMatchObject({ tool: 'search_notes', target: 'ui: button', status: 'done', output: expect.stringContaining('SECRETTOPIC') })
    expect(brain.panel(id).notes).toHaveLength(5)
  })

  it('does not offer the search without notes', async () => {
    await run(project().id, { say: 'Hi.' }, { text: 'Hi.' })
    expect(fake.seen.find((s) => s.body?.tools && isMain(s.body))!.body.tools.map((t: any) => t.function.name)).not.toContain('search_notes')
    expect(toMain()[0]).not.toContain('notes from earlier work')
  })
})
