import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Learning, periodStart, type Verdict } from '../src/main/brain/learning'
import { fits, privateParts, stackOf, toTags } from '../src/main/brain/lessons'
import { Db } from '../src/main/db'

let dir: string, db: Db, l: Learning, n = 0, clock = Date.now(), tokens = 500
const folder = (p: string) => path.join(dir, p), at = (p: string) => ({ id: p, folder: folder(p) })
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'zorqel-notes-')); db = new Db(path.join(dir, 'a.db')); clock = Date.now(); tokens = 500
  l = new Learning(db, () => tokens, () => clock)
  for (const [p, name] of [['p', 'Billing Suite'], ['q', 'Weather']] as const) { mkdirSync(folder(p)); db.run("INSERT INTO projects (id, name, folder, local_only, created_at) VALUES (?, ?, ?, 0, 1)", p, name, folder(p)) }
  writeFileSync(path.join(folder('p'), 'invoice.ts'), 'export function parseInvoice(x: string) { return x }\n')
})
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

const task = (created = clock) => { const id = `t${n++}`; db.run("INSERT INTO tasks (id, project_id, title, model_ref, model_label, state, review, created_at, updated_at) VALUES (?, 'p', ?, 'main', 'M', 'done', 'open', ?, 1)", id, `Task ${id}`, created); db.run("INSERT INTO model_calls (task_id, at, role, model_ref, model_label, model_id, host, ms, outcome, local, received) VALUES (?, 1, 'main', 'main', 'Qwen', 'm', 'secret-host.example.com', 1, 'ok', 1, 10)", id); return id }
const good = (o: Partial<Verdict> = {}): Verdict => ({ ok: true, kind: 'tests', reason: '', command: 'npm test', fixed: true, failure: '', versions: {}, ...o })
const general = { situation: 'When a program writes a settings file', wrong: 'A crash in the middle left half a file', worked: 'Write to a temporary file, then rename it' }
const save = (o: object = {}, projectId: string | null = null) => { l.saveNote({ ...general, projectId, category: 'files', enabled: true, ...o }); return l.notes(projectId)[0]! }

describe('what a general lesson may say', () => {
  it('finds names of projects, paths, files, code, addresses and secrets', () => {
    const projects = [{ name: 'Billing Suite', folder: folder('p') }]
    for (const [text, reason] of [['Seen in the billing suite', 'names the project'], ['Look in C:\\work\\x', 'a path'], ['See src/cart/total.js', 'a path'], ['Fix in helper.py', 'names the file "helper.py"'], ['Then parseInvoice breaks', 'code from "Billing Suite"'], ['Use x => x + 1', 'contains code'], ['Call 10.0.0.4', 'an address'], ['Key sk-abcdefghijklmnopqrstuvwx', 'password or key']] as const) expect(privateParts(text, projects).join(), text).toContain(reason)
    for (const text of ['Read and/or write with TCP/IP', 'Put useEffect cleanup in React components', 'Pin versions in package.json for Node.js', 'Handle EBUSY and retry the rename on Windows']) expect(privateParts(text, projects), text).toEqual([])
  })

  it('refuses such a text when it is written, moved, approved or imported', () => {
    expect(() => save({ worked: 'Call parseInvoice again' })).toThrow('cannot be a general lesson yet')
    const note = save({ situation: 'The Billing Suite loses invoices' }, 'p')
    expect(() => l.move(note.id, null)).toThrow('names the project')
    expect(l.notes(null)).toEqual([])
    const file = JSON.stringify({ zorqel: 'notes', version: 1, notes: [{ type: 'general', ...general, wrong: 'See D:\\secret\\plan' }, { type: 'general', ...general }, { type: 'project', ...general }] })
    expect(l.importNotes(file, null)).toEqual({ added: 1, skipped: [expect.stringContaining('a path'), expect.stringContaining('project note')] })
  })

  it('turns a model\'s suggestion into a project note when it tells too much', () => {
    const t = task(), kept = l.addLesson('p', t, { ...general, worked: 'Change parseInvoice first', type: 'general' }, good(), ['invoice.ts'])
    expect(kept).toMatchObject({ projectId: 'p', approved: true, files: ['invoice.ts'] })
  })
})

describe('approval and choice', () => {
  it('uses a suggested general lesson only after approval, and then in other projects', () => {
    const lesson = l.addLesson('p', task(), { ...general, type: 'general', tags: toTags({ systems: ['Win32'] }) }, good(), ['invoice.ts'])!
    expect(lesson).toMatchObject({ projectId: null, approved: false, files: [], evidence: '', tags: { systems: ['windows'] } })
    const find = () => l.relevant(at('q'), task(), 'The settings file is broken after a crash')
    expect(find()).toEqual([])
    l.approve(lesson.id)
    expect(find().map((x) => x.id)).toEqual([lesson.id])
    expect(l.use(task(), find())).toContain('General lesson. Situation: When a program writes a settings file')
  })

  it('matches tags with the languages and frameworks of the project', () => {
    writeFileSync(path.join(folder('q'), 'main.py'), ''); writeFileSync(path.join(folder('q'), 'requirements.txt'), 'flask==3\n')
    expect(stackOf(folder('q'))).toMatchObject({ languages: ['python'], frameworks: ['flask'] })
    save({ tags: { languages: ['TS'], frameworks: [], systems: [] } })
    const text = 'settings file broken after a crash'
    expect([l.relevant(at('p'), task(), text).length, l.relevant(at('q'), task(), text).length]).toEqual([1, 0])
    expect(l.relevant(at('q'), task(), `${text}, port it to typescript`)).toHaveLength(1)
    expect(fits(toTags({}), stackOf(folder('q')), '')).toBe(true)
  })

  it('stays within the token limit', () => {
    for (let i = 0; i < 6; i++) save({ situation: `Settings file number${i} breaks after a crash ${'word '.repeat(100)}`, wrong: `case${i}`, worked: `Do step${i} ${'more '.repeat(20)}` }, 'p')
    const size = () => l.relevant(at('p'), task(), 'settings file crash').reduce((sum, x) => sum + x.situation.length + x.wrong.length + x.worked.length, 0)
    expect(size()).toBeGreaterThan(1000)
    expect(size()).toBeLessThanOrEqual(2000)
    tokens = 180
    expect(size()).toBeLessThanOrEqual(720)
  })

  it('exports without server addresses, imports again without doubles, and asks for approval', () => {
    const lesson = l.addLesson('p', task(), { ...general, type: 'general' }, good(), [])!
    const file = l.exportNotes(null)
    expect(file).toContain('"Qwen"')
    expect(file).not.toContain('secret-host')
    expect(l.importNotes(file, null)).toEqual({ added: 0, skipped: [expect.stringContaining('already have it')] })
    l.removeNote(lesson.id)
    expect(l.importNotes(file, null).added).toBe(1)
    expect(l.notes(null)[0]).toMatchObject({ origin: 'import', approved: false, situation: general.situation })
    expect(() => l.importNotes('{"a":1}', null)).toThrow('not a file with notes')
  })

  it('moves a note both ways', () => {
    const note = save({}, 'p')
    l.move(note.id, null)
    expect(l.notes('p')).toEqual([]); expect(l.notes(null)).toMatchObject([{ id: note.id, projectId: null }])
    l.move(note.id, 'q')
    expect(l.notes('q')).toMatchObject([{ id: note.id }])
  })

  it('shows which tasks had a note and flags one that mostly fails, until the user trusts it again', () => {
    const note = save({}, 'p')
    const run = (ok: boolean) => { const t = task(); clock += 1000; l.use(t, [note]); l.check(t, 'npm test', ok, ok ? 'ℹ pass 1' : 'ℹ fail 1', {}); l.record(t, good({ ok }), 'done') }
    run(true); run(false)
    expect(l.notes('p')[0]).toMatchObject({ flag: '', uses: 2, usesVerified: 1, usesFailed: 1, tasks: [{ outcome: 'failed' }, { outcome: 'helped' }] })
    run(false)
    expect(l.notes('p')[0]!.flag).toBe('It was used in 2 tasks that failed, and in 1 that passed.')
    clock += 1000
    l.saveNote({ ...general, id: note.id, projectId: 'p', category: 'files', enabled: true })
    run(false)
    expect(l.notes('p')[0]!.flag, 'one new failure is not enough').toBe('')
    run(false)
    expect(l.notes('p')[0]!.flag).toContain('2 tasks that failed')
  })
})

it('does not give a note only because of the language and everyday words', () => {
  l.saveNote({ projectId: null, situation: 'When a crash test waits for a child process', wrong: 'It called readline on an output that was not captured', worked: 'Capture the output, then read the readiness marker', category: 'tests', enabled: true, tags: { languages: ['python'], frameworks: [], systems: [] } })
  const find = (text: string) => l.relevant({ id: 'p', folder: dir }, task(), text).length
  expect(find('python -c "print(open(1).read())" TypeError: unsupported operand for str and int')).toBe(0)
  expect(find('The child was killed, and readline gave None instead of the marker, python')).toBe(1)
})

describe('resetting the progress', () => {
  // Wednesday, 16 December 2026, local time.
  const now = new Date(2026, 11, 16, 15, 0).getTime(), day = (d: number, h = 12) => new Date(2026, 11, d, h).getTime()
  const fill = () => { clock = now; for (const d of [day(16, 0), day(16), day(14, 0), day(13, 23), day(1)]) l.record(task(d), good(), 'done') }
  it('knows local days and weeks that start on Monday', () => {
    expect(periodStart('today', now)).toBe(day(16, 0))
    expect(periodStart('week', now)).toBe(day(14, 0))
    expect(periodStart('week', day(20, 23)), 'Sunday belongs to the week before').toBe(day(14, 0))
    expect(periodStart('week', day(14, 0))).toBe(day(14, 0))
  })

  it('shows what goes, removes it from the longer totals too, and touches nothing else', () => {
    fill()
    db.run("INSERT INTO spending (at, task_id, cost, tokens) VALUES (?, 't-any', 1.5, 10)", now)
    save({}, 'p')
    const count = () => ['tasks', 'projects', 'project_notes', 'spending', 'chats'].map((t) => db.get(`SELECT count(*) n FROM ${t}`)!.n), before = count()
    const p = l.progress(null)
    expect([p.today.tasks, p.week.tasks, p.all.tasks]).toEqual([2, 3, 5])
    expect(l.resetPreview('week')).toMatchObject({ from: day(14, 0), totals: { tasks: 3, verified: 3 }, first: day(14, 0), last: day(16) })
    l.reset('today')
    const q = l.progress(null)
    expect([q.today.tasks, q.week.tasks, q.all.tasks, q.months[0]!.tasks]).toEqual([0, 1, 3, 3])
    l.reset('week')
    expect(l.progress(null).all.tasks).toBe(2)
    l.reset('all')
    expect(l.progress(null)).toMatchObject({ all: { tasks: 0 }, months: [] })
    expect(count()).toEqual(before)
  })

  it('does not bring a removed result back when its task goes on', () => {
    fill()
    const t = db.get('SELECT id FROM tasks ORDER BY created_at DESC')!.id
    l.reset('today')
    l.record(t, good(), 'done')
    expect(l.progress(null).today.tasks).toBe(0)
  })

  it('exports a table a spreadsheet can open safely', () => {
    clock = now
    const t = task(day(16))
    db.run("UPDATE tasks SET model_label = '=HYPERLINK(\"x\")' WHERE id = ?", t)
    l.record(t, good(), 'done')
    const [head, row] = l.exportProgress('today').split('\r\n')
    expect(head).toContain('"Main model"')
    expect(row).toContain('"\'=HYPERLINK(""x"")"')
    expect(row).toContain('"2026-12-16 12:00:00"')
  })
})
