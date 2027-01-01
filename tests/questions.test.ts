import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { programs, refusedBefore, technologyOpen, technologyQuestion } from '../src/main/brain/questions'
import { CLOCK } from '../src/main/sandbox/clock'
import { brainKit, say, shell, write } from './brain-kit'
import type { Play } from './fake-server'

const SNAKE = 'I want you to create the snake game inspired from the Nokia snake game.\nBut must be in animated and colored and have sounds effect.'
let k: Awaited<ReturnType<typeof brainKit>>
beforeAll(async () => { k = await brainKit('questions') })
afterEach(async (ctx) => { await k.after(ctx.task.result?.state === 'fail', ctx.task.name) })
afterAll(() => k.close())
const start = (projectId: string, text = SNAKE) => k.brain.start({ projectId, modelRef: k.main, text }).id
const Q = { question: 'With which language?', options: [{ label: 'Python', why: 'Runs here.' }, { label: 'Java', why: 'Needs Java.' }, { label: 'C++', why: 'Fast, but more work.' }], recommended: 1 }
const waiting = async (id: string) => { await k.app.waitFor(() => k.tools(id).some((t) => t.ask) || !['running', 'waiting'].includes(k.task(id).state), 30_000); return k.tools(id).find((t) => t.ask)! }

describe('before new work', () => {
  it('the user chooses, and the choice holds for the whole task', async () => {
    k.kit.settings.askFirst = true
    k.fake.forms.submit_questions = () => ({ tool: 'submit_questions', args: { questions: [Q] } })
    k.plays(write('a.txt', 'x'), say('Done.'))
    const p = k.project({}), id = start(p.id), d = await k.asked(id)
    expect(d).toMatchObject({ kind: 'questions', questions: [{ question: Q.question, recommended: 0, options: Q.options }] })
    expect([k.toMain().length, p.has('a.txt')], 'nothing begins before the answer').toEqual([0, false])
    k.brain.decide({ taskId: id, id: d.id, choice: 'answer', answers: ['Java'] })
    await k.ended(id)
    expect(k.told(k.toMain()[0])).toMatch(/Nokia snake game[\s\S]*The user decided this\. It holds for the whole task:\n- With which language\? Java/)
    expect(k.notes(id).join()).toContain('With which language? Java')
  })

  it('Zorqel asks for the technology itself when the model sees nothing to ask', async () => {
    k.kit.settings.askFirst = true
    k.plays(say('Done.'))
    const id = start(k.project({}).id), d = await k.asked(id)
    expect(d.questions![0]).toMatchObject({ question: 'What should it be made with?', recommended: null })
    expect(d.questions![0]!.options.length).toBeGreaterThan(1)
    k.brain.decide({ taskId: id, id: d.id, choice: 'auto' })
    await k.ended(id)
    expect(k.told(k.toMain()[0])).not.toContain('The user decided this')
  })

  it('asks nothing for repairs, in follow-ups, or when it is turned off', async () => {
    const p = k.project({ 'a.py': 'x = 1\n' })
    k.kit.settings.askFirst = true
    k.fake.forms.submit_questions = () => ({ tool: 'submit_questions', args: { questions: [Q] } })
    k.plays(say('Done.'), say('Done.'), say('Done.'))
    const id = start(p.id, 'Fix the bug in a.py')
    await k.ended(id)
    k.brain.send({ taskId: id, modelRef: k.main, text: SNAKE })
    await k.ended(id)
    k.kit.settings.askFirst = false
    await k.ended(start(k.project({}).id))
    expect(k.form('submit_questions')).toHaveLength(0)
  })

  it('the model can ask in the middle of the work', async () => {
    k.plays({ tool: 'ask_user', args: Q } as Play, say('Done.'))
    const id = start(k.project({}).id), d = await k.asked(id)
    k.brain.decide({ taskId: id, id: d.id, choice: 'answer', answers: ['Rust, please'] })
    await k.ended(id)
    expect(JSON.stringify(k.toMain()[1].messages.at(-1))).toContain('With which language? Rust, please')
  })
})

describe('a denial with a reason', () => {
  // A project where every command asks.
  const asking = () => { const p = k.project({}); k.brain.updateProject({ id: p.id, shell: 'ask' }); return p }
  const chrome = '& "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --headless --screenshot=a.png file:///x'
  it('is an order: the same program does not come back in another form, and the model is reminded and asked', async () => {
    const p = asking()
    k.plays(shell(chrome), { tool: 'start_test', args: { command: chrome.replace('--headless', '--headless=new'), checks: ['x'] } } as Play, shell('Start-Process msedge --headless'), write('a.txt', 'x'), say('Done.'), say('I used only my own tools.'))
    const id = start(p.id), t = await waiting(id)
    k.brain.reply({ id: t.ask!.id, decision: 'deny', note: 'Use only the tools you have' })
    await k.ended(id)
    expect(k.tools(id).map((x) => x.status)).toEqual(['denied', 'denied', 'denied', 'done'])
    for (const x of k.tools(id).slice(1, 3)) expect(x.output).toMatch(/already refused it in this task and said: "Use only the tools you have"/)
    const bodies = k.toMain()
    expect(JSON.stringify(bodies[1].messages.at(-1))).toContain('Do exactly this next')
    expect(JSON.stringify(bodies[4].messages.at(-1))).toContain('The user told you in this task')
    expect(k.told(bodies[5])).toMatch(/Before you finish: the user told you this[\s\S]*Use only the tools you have/)
    expect(k.task(id).state).toBe('done')
  })

  it('does not come between a question of the model and the user', async () => {
    k.plays(shell(chrome), say('That is not possible here. Shall I leave it out?'))
    const id = start(asking().id), t = await waiting(id)
    k.brain.reply({ id: t.ask!.id, decision: 'deny', note: 'Not with Chrome' })
    await k.ended(id)
    expect([k.task(id).state, k.toMain().length]).toEqual(['done', 2])
  })

  it('covers the same program under other names, but not every use of a common tool', () => {
    const no = (c: string) => refusedBefore(c, [{ command: chrome, note: '' }, { command: 'python -m http.server', note: '' }, { command: 'ffmpeg -i a b', note: '' }]) !== null
    expect(['chrome --version', '& msedge.exe x', "python -c \"p.chromium.launch(channel='msedge')\"", 'python  -m http.server', 'cd x; ffmpeg.exe -h'].map(no)).toEqual([true, true, true, true, true])
    expect(['python app.py', 'npm test', 'Get-ChildItem', 'git status'].map(no)).toEqual([false, false, false, false])
    expect([...programs('Get-Content a | node b.js')]).toEqual([])
  })
})

it('"always" for a web site holds for the project, and can be taken back', async () => {
  const p = k.project({}), JPG = Buffer.from([0xff, 0xd8, 0xff, 1]), file = (n: string): Play => ({ tool: 'get_file', args: { url: `https://a.example.com/${n}.jpg`, path: `${n}.jpg` } } as Play)
  k.kit.get = async () => ({ status: 200, type: '', to: null, body: JPG })
  k.plays(file('one'), say('Done.'), file('two'), say('Done.'), file('three'), say('Done.'))
  let id = start(p.id), t = await waiting(id)
  expect(t.ask!.always).toBe('sites')
  k.brain.reply({ id: t.ask!.id, decision: 'always' })
  await k.ended(id)
  expect(k.brain.projects().find((x) => x.id === p.id)!.sites).toEqual(['a.example.com'])
  await k.brain.accept(id)
  id = start(p.id)
  await k.ended(id)
  expect([p.has('two.jpg'), k.tools(id)[0]!.status]).toEqual([true, 'done'])
  await k.brain.accept(id)
  k.brain.updateProject({ id: p.id, sites: [] })
  id = start(p.id)
  t = await waiting(id)
  expect(t.ask!.reasons.join()).toContain('a.example.com')
  await k.brain.stop(id)
})

it('one answer covers all questions about the same site that are already open', async () => {
  const p = k.project({}), JPG = Buffer.from([0xff, 0xd8, 0xff, 1])
  k.kit.get = async (url) => ({ status: 200, type: '', to: null, body: url.includes('api.php') ? Buffer.from('{}') : JPG })
  const find = (words: string) => ({ tool: 'find_pictures', args: { words } })
  for (const decision of ['always', 'once'] as const) {
    k.brain.updateProject({ id: p.id, sites: [] })
    // The model asks for everything in one reply, so all questions are open before the first answer.
    k.plays({ calls: [find('Burj Khalifa'), find('Palm Jumeirah'), find('Dubai Marina'), { tool: 'get_file', args: { url: 'https://b.example.com/x.jpg', path: 'x.jpg' } }] }, say('Done.'))
    const id = start(p.id)
    await k.app.waitFor(() => k.tools(id).filter((t) => t.ask).length === 4, 30_000)
    k.brain.reply({ id: k.tools(id)[0]!.ask!.id, decision })
    await k.app.waitFor(() => k.tools(id).filter((t) => t.ask).length === 1, 20_000)
    const other = k.tools(id).find((t) => t.ask)!
    expect(other.tool, 'another site is still asked for').toBe('get_file')
    k.brain.reply({ id: other.ask!.id, decision: 'once' })
    await k.ended(id)
    expect(k.tools(id).map((t) => t.status)).toEqual(['done', 'done', 'done', 'done'])
    expect(k.brain.projects().find((x) => x.id === p.id)!.sites.length).toBe(decision === 'always' ? 3 : 0)
    if (k.task(id).review === 'open') await k.brain.accept(id)
  }
})

it('knows when the technology is open', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'zorqel-open-')), empty = path.join(root, 'e'), full = path.join(root, 'f')
  mkdirSync(empty); mkdirSync(path.join(full, 'src'), { recursive: true }); writeFileSync(path.join(full, 'src/a.py'), ''); writeFileSync(path.join(empty, 'notes.txt'), '')
  expect([SNAKE, 'Erstelle ein Snake-Spiel', 'Crée un jeu de serpent', 'Build a calculator'].map((t) => technologyOpen(t, empty))).toEqual([true, true, true, true])
  expect(['Create the snake game in Python', 'Create a landing page for a restaurant', 'Write a C++ program', 'What is in this folder?'].map((t) => technologyOpen(t, empty))).toEqual([false, false, false, false])
  expect(technologyOpen(SNAKE, full)).toBe(false)
  expect(technologyQuestion(['HTML and JavaScript in the browser']).options).toHaveLength(2)
  rmSync(root, { recursive: true, force: true })
})

it('the clock of a tested page stands still and goes on without a jump', async () => {
  const w: any = { performance: { now: () => performance.now() }, setTimeout, clearTimeout, requestAnimationFrame: (f: any) => setTimeout(() => f(0), 10), cancelAnimationFrame: clearTimeout, Date, document: { getAnimations: () => [] }, Reflect, Map, Math, Number, Object, String }
  w.window = w
  vm.runInNewContext(CLOCK, w)
  const seen: string[] = [], wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  let frames = 0
  const loop = () => { frames++; w.requestAnimationFrame(loop) }
  loop()
  w.setTimeout(() => seen.push('late'), 150)
  const every = w.setInterval(() => seen.push('tick'), 40), gone = w.setTimeout(() => seen.push('never'), 20)
  w.clearTimeout(gone)
  await wait(100)
  w.__zorqelClock.stop()
  const at = [w.performance.now(), w.Date.now(), seen.length, frames]
  await wait(400)
  expect([w.performance.now(), w.Date.now(), seen.length, frames]).toEqual(at)
  expect(seen).not.toContain('late')
  w.__zorqelClock.go()
  expect(w.performance.now() - at[0]!).toBeLessThan(20)
  await wait(150)
  w.clearInterval(every)
  expect(seen).toContain('late')
  expect(seen).not.toContain('never')
  expect(frames).toBeGreaterThan(at[3]!)
  expect([new w.Date(0).getTime(), new w.Date() instanceof Date, typeof w.Date()]).toEqual([0, true, 'string'])
  w.__zorqelClock.stop()
})
