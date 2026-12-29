import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { guessCategory, guessType, Learning, writeLesson, type Verdict } from '../src/main/brain/learning'
import { Db } from '../src/main/db'
import type { GatewayEvent } from '../src/main/gateway'
import type { NoteCategory, Source } from '../src/shared/types'

let dir: string, db: Db, l: Learning, n = 0
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'zorqel-learn-')); db = new Db(path.join(dir, 'a.db')); l = new Learning(db)
  for (const p of ['p', 'q']) db.run("INSERT INTO projects (id, name, folder, local_only, created_at) VALUES (?, ?, ?, 0, 1)", p, p, dir)
})
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

const task = (project = 'p') => { const id = `t${n++}`; db.run("INSERT INTO tasks (id, project_id, title, model_ref, model_label, state, review, created_at, updated_at) VALUES (?, ?, 'x', 'main', 'M', 'done', 'open', ?, 1)", id, project, Date.now()); return id }
const call = (t: string, ref: string, local: boolean) => db.run("INSERT INTO model_calls (task_id, at, role, model_ref, model_label, model_id, host, ms, outcome, local, received) VALUES (?, 1, 'main', ?, ?, ?, 'h', 1, 'ok', ?, 10)", t, ref, ref, ref, local ? 1 : 0)
const source = (modelRef: string, local = false): Source => ({ role: 'main', modelRef, model: modelRef, host: 'h', local })
const good = (o: Partial<Verdict> = {}): Verdict => ({ ok: true, kind: 'tests', reason: '', command: 'npm test', fixed: true, failure: '', versions: {}, ...o })

describe('verification', () => {
  const v = { 'a.js': 'h1' }, changes = [{ file: 'a.js', status: 'modified' }]
  it('needs a passing run of the final code', () => {
    const t = task()
    expect(l.verdict(t, v, changes)).toMatchObject({ ok: false, reason: 'No test or build ran.' })
    l.check(t, 'npm test', false, 'ℹ fail 2', {})
    expect(l.verdict(t, v, changes).ok).toBe(false)
    l.check(t, 'npm test', true, 'ℹ pass 4\nℹ fail 0', v)
    expect(l.verdict(t, v, changes)).toMatchObject({ ok: true, kind: 'tests', fixed: true, failure: 'ℹ fail 2' })
    expect(l.verdict(t, { 'a.js': 'h2' }, changes)).toMatchObject({ ok: false, reason: 'Files changed after the last passing run.' })
  })

  it('is not fooled by empty runs, hidden exit codes, a smaller test run or changed tests', () => {
    for (const [command, output, ok] of [['npm test', 'ℹ tests 0\nℹ pass 0\nℹ fail 0', false], ['pytest', 'collected 0 items\nno tests ran', false], ['npm test || true', 'crashed badly', false], ['npm test | tail -3', 'something', false], ['npm test | tail -3', 'Tests  5 passed (5)', true], ['npm test', 'Tests  1 failed | 5 passed', false], ['tsc -p .', '', true]] as const) {
      const t = task()
      l.check(t, command, true, output, v)
      expect(l.verdict(t, v, changes).ok, `${command}: ${output}`).toBe(ok)
    }
    let t = task()
    l.check(t, 'npm test', false, 'ℹ fail 3', v); l.check(t, 'npm test -- one', true, 'ℹ pass 1', v)
    expect(l.verdict(t, v, changes).ok).toBe(false)
    t = task()
    l.check(t, 'npm test', true, 'ℹ pass 1', { 'a.js': 'h1', 'test/a.test.js': 'x' })
    expect(l.verdict(t, { 'test/a.test.js': 'x', 'a.js': 'h1' }, [...changes, { file: 'test/a.test.js', status: 'modified' }]).reason).toContain('existing tests were changed')
    expect(l.verdict(t, { 'test/a.test.js': 'x', 'a.js': 'h1' }, [...changes, { file: 'test/a.test.js', status: 'added' }]).ok).toBe(true)
  })
})

describe('project notes', () => {
  const lesson = { situation: 'Dates from the billing import are off by one month', wrong: 'parseInvoice treats months as starting at 1', worked: 'Subtract 1 from the month in src/invoice.js' }
  const add = (sources: Source[] = [source('main', true)], x = lesson, files: string[] = []) => { const t = task(); for (const s of sources) call(t, s.modelRef, s.local); return l.addLesson('p', t, x, good(), files) }
  const find = (text: string, o: { project?: string; task?: string } = {}) => l.relevant({ id: o.project ?? 'p', folder: dir }, o.task ?? task(), text)

  it('finds a note by what it is about, and only in its own project', () => {
    add()
    expect(find('The invoice import shows the wrong month')).toHaveLength(1)
    expect(find('AssertionError in parseInvoice: month 13')).toHaveLength(1)
    expect(find('The tests fail. Find out why and fix it.')).toHaveLength(0)
    expect(find('Change the colour of the login button')).toHaveLength(0)
    expect(find('The invoice import shows the wrong month', { project: 'q' })).toHaveLength(0)
  })

  it('finds a note when its file or the test of that file fails, whatever words the model chose', () => {
    mkdirSync(path.join(dir, 'src')); writeFileSync(path.join(dir, 'src/cart.js'), ''); writeFileSync(path.join(dir, 'src/index.js'), '')
    // The first line is what a real model wrote.
    add(undefined, { situation: 'When calculating shopping cart totals in `src/cart.js`.', wrong: 'Off by one.', worked: 'Begin at zero.' }, ['src/cart.js'])
    add(undefined, { situation: 'Exports are missing', wrong: 'Forgotten line here', worked: 'Export it properly' }, ['src/index.js'])
    for (const t of ['at file:///C:/x/test/cart.test.js:5:42', 'FAILED tests/test_cart.py', 'src\\cart.js:4', 'cart_test.go:3: got 5']) expect(find(t).map((x) => x.files), t).toEqual([['src/cart.js']])
    for (const t of ['shopcart.js broke', 'cart is empty', 'my-cart.js', 'index.js:3 boom']) expect(find(t), t).toEqual([])
    expect(find('the total of a shopping list')).toHaveLength(1)
  })

  it('keeps to a small number and size, best first', () => {
    for (let i = 0; i < 8; i++) l.saveNote({ projectId: 'p', situation: `Invoice import month number${i} ${'alpha beta gamma delta '.slice(0, i * 3)}`, wrong: 'x'.repeat(400), worked: `step${i}`, category: 'logic', enabled: true })
    const found = find('invoice import month alpha beta gamma')
    expect(found.length).toBeLessThanOrEqual(3)
    expect(found[0]!.situation).toContain('number7')
    const t = task()
    l.use(t, find('invoice import month', { task: t }))
    expect(find('invoice import month', { task: t })).toHaveLength(0)
  })

  it('works the same whichever local model wrote it or reads it', () => {
    add([source('gemma', true), source('reviewer')])
    expect(l.notes('p')[0]!.sources.map((s) => s.modelRef).sort()).toEqual(['gemma', 'reviewer'])
    const later = task()
    db.run("UPDATE tasks SET model_ref = 'qwen' WHERE id = ?", later)
    expect(find('invoice import month', { task: later })).toHaveLength(1)
  })

  const many = (count: number, category: NoteCategory, topic: string) => { for (let i = 0; i < count; i++) l.saveNote({ projectId: 'p', situation: `${topic} case number ${i} ${'padding words '.repeat(6)}`, wrong: 'x'.repeat(200), worked: `step ${i}`, category, enabled: true }) }

  it('stays small however many notes there are', () => {
    many(300, 'database', 'Migration of the invoice table'); many(200, 'ui', 'Button of the login dialog')
    const overview = l.overview({ id: 'p', folder: dir })
    expect(overview).toBe('database (300), ui (200)')
    const t = task(), auto = l.use(t, find('migration of the invoice table', { task: t }))
    expect(auto.length).toBeLessThan(3000)
    let all = 0
    for (let i = 0; i < 10; i++) { const s = l.search({ id: 'p', folder: dir }, t, { category: 'database' }); expect(s.text.length).toBeLessThan(4500); all += s.notes.length }
    expect(all, 'a model cannot fill its context by searching again and again').toBe(12)
  })

  it('looks up by kind and by words, never repeats a note, and leaves out what is turned off', () => {
    many(2, 'database', 'Migration of the invoice table'); many(3, 'ui', 'Button of the login dialog')
    const t = task(), p = { id: 'p', folder: dir }, search = (by: object) => l.search(p, t, by)
    l.saveNote({ ...lesson, id: l.notes('p')[0]!.id, projectId: 'p', category: 'ui', enabled: false })
    expect(search({ words: 'login button' }).notes).toHaveLength(2)
    expect(search({ category: 'ui' })).toMatchObject({ notes: [], text: expect.stringContaining('No further notes fit') })
    expect(search({ category: 'database', words: 'weather' }).text).toMatch(/There are: (database \(2\), ui \(2\)|ui \(2\), database \(2\))/)
    expect(search({ category: 'nonsense', words: 5 }).notes).toHaveLength(2)
    expect(l.notes('p').filter((x) => x.uses === 1)).toHaveLength(4)
  })

  it('guesses a kind for notes without one', () => {
    for (const [text, files, kind] of [['The SQL query is slow', [], 'database'], ['Text overlaps', ['src/app.css'], 'ui'], ['The API answers 404', [], 'network'], ['Off by one in total', ['src/cart.js'], 'logic']] as const) expect(guessCategory(text, [...files]), text).toBe(kind)
  })

  it('accepts only verified fixes, removes secrets, and does not repeat itself', () => {
    const t = task(); call(t, 'main', true)
    expect(() => l.addLesson('p', t, lesson, good({ ok: false }), [])).toThrow('verified')
    expect(() => l.addLesson('p', t, lesson, good({ fixed: false }), [])).toThrow('verified')
    expect(add(undefined, { ...lesson, worked: 'Use sk-abcdefghijklmnopqrstuvwx as key' })!.worked).not.toContain('sk-abc')
    expect(add()).toBeNull()
    expect(l.notes('p')).toHaveLength(1)
  })

  it('stops using notes that proved wrong, until the user turns them on again', () => {
    const note = add()!
    for (let i = 0; i < 2; i++) { const t = task(); l.use(t, [note]); l.check(t, 'npm test', false, 'ℹ fail 1', {}); l.record(t, good({ ok: false }), 'done') }
    expect(l.notes('p')[0]!.flag).toContain('tasks that failed')
    expect(find('invoice import month')).toHaveLength(0)
    l.saveNote({ ...lesson, id: note.id, projectId: 'p', category: 'logic', enabled: true })
    expect(find('invoice import month')).toHaveLength(1)
    l.undone(note.taskId!)
    expect(l.notes('p')[0]!.flag).toContain('undone')
  })

  it('flags a note when its files are gone', () => {
    mkdirSync(path.join(dir, 'src')); writeFileSync(path.join(dir, 'src/invoice.js'), '')
    add(undefined, lesson, ['src/invoice.js'])
    expect(find('invoice import month')).toHaveLength(1)
    rmSync(path.join(dir, 'src'), { recursive: true })
    expect(find('invoice import month')).toHaveLength(0)
    expect(l.notes('p')[0]!.flag).toContain('no longer exist')
  })

  it('makes no note from a useless answer', async () => {
    const say = (text: string) => async function* (): AsyncGenerator<GatewayEvent> { yield { type: 'text', text } }
    const data = { task: 't', failure: 'f', diff: 'd' }
    for (const bad of ['', 'Sure! I fixed it.', '{"situation":"a"}', '{"situation":"","wrong":"","worked":""}', '{broken']) expect(await writeLesson(say(bad), data), bad).toBeNull()
    expect(await writeLesson(say(`Here:\n${JSON.stringify(lesson)}`), data)).toEqual(lesson)
    expect(await writeLesson(say(JSON.stringify({ ...lesson, category: 'database' })), data)).toMatchObject({ category: 'database' })
    expect(await writeLesson(say(JSON.stringify({ ...lesson, category: 'magic' })), data)).not.toHaveProperty('category')
  })
})

describe('progress and small helpers', () => {
  it('counts every attempted task, and only verified ones as success', () => {
    const run = (verified: boolean, o: { rescue?: boolean; reviewer?: boolean; cloud?: boolean; undo?: boolean; text?: string } = {}) => {
      const t = task()
      call(t, 'main', !o.cloud)
      if (o.reviewer) db.run("INSERT INTO findings (task_id, review_id, at, severity, lowered, problem, evidence, suggestion, models, status) VALUES (?, 1, 1, 'warning', 0, 'p', '', '', '[]', 'sent')", t)
      if (o.rescue) db.run("INSERT INTO rescues (task_id, at, rule, why, model, state, message, first_call, last_call) VALUES (?, 1, 'loop', 'w', 'M', 'solved', 'Try this', 0, 0)", t)
      l.record(t, good({ ok: verified }), 'done')
      if (o.undo) l.undone(t)
      return t
    }
    run(true); run(true, { reviewer: true }); run(true, { rescue: true }); run(true, { cloud: true }); run(true, { undo: true }); run(false)
    const deleted = run(true)
    l.setType(deleted, 'fix')
    db.run('DELETE FROM tasks WHERE id = ?', deleted)
    expect(l.progress(null).all).toMatchObject({ tasks: 7, verified: 5, alone: 2, rescues: 1, rescued: 1 })
    expect(l.progress('fix').all).toMatchObject({ tasks: 1, verified: 1, alone: 1 })
    expect(l.progress(null).months).toHaveLength(1)
  })

  it('guesses the kind of task', () => {
    for (const [t, k] of [['The tests fail. Find out why and fix it.', 'fix'], ['Rename total to sum', 'refactor'], ['Write tests for cart.js', 'tests'], ['Update the README', 'docs'], ['Add a dark theme', 'feature'], ['How does this work?', 'other']]) expect(guessType(t!), t).toBe(k)
  })
})
