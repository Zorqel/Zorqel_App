import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { RULES } from '../src/main/brain/opencode'
import { decide } from '../src/main/brain/policy'
import type { SandboxStatus } from '../src/shared/types'
import { brainKit, read, say, shell, write } from './brain-kit'

let k: Awaited<ReturnType<typeof brainKit>>
beforeAll(async () => { k = await brainKit('boxed') })
afterEach(async (ctx) => { await k.after(ctx.task.result?.state === 'fail', ctx.task.name) })
afterAll(() => k.close())

const start = (projectId: string) => k.brain.start({ projectId, modelRef: k.main, text: 'Do it.' }).id
const waiting = async (id: string) => { await k.app.waitFor(() => k.tools(id).some((t) => t.ask) || !['running', 'waiting'].includes(k.task(id).state), 30_000); return k.tools(id).find((t) => t.ask)! }
/** Pretends that the sandbox is not available, or fails when it is used. */
async function without(change: { off?: string; fails?: string }, work: () => Promise<void>) {
  const { check, start: begin } = k.kit.box, state: SandboxStatus = { state: 'off', reason: change.off ?? '' }
  if (change.off) { k.kit.box.check = async () => state; Object.defineProperty(k.kit.box, 'status', { get: () => state, configurable: true }) }
  if (change.fails) k.kit.box.start = async () => { throw new Error(change.fails) }
  try { await work() } finally { k.kit.box.check = check; k.kit.box.start = begin; delete (k.kit.box as any).status }
}

describe('commands of the model', () => {
  it('run in the sandbox, and a blocked one says why', async () => {
    const p = k.project({ 'a.txt': 'x' }), outside = path.join(path.dirname(p.folder), 'planted.txt')
    k.plays(shell(`Set-Content '${outside}' x`), shell('Set-Content b.txt fine'), say('Done.'))
    // "always" asks nothing, because the sandbox closes everything outside.
    const id = start(p.id)
    await k.ended(id)
    expect(k.tools(id).every((t) => !t.ask)).toBe(true)
    expect([existsSync(outside), p.has('b.txt')]).toEqual([false, true])
    expect(k.tools(id)[0]).toMatchObject({ status: 'failed', output: expect.stringContaining('The sandbox allows writing only in the project folder') })
    expect(JSON.stringify(k.toMain().at(-1).messages)).toContain('The sandbox allows writing only')
  })

  it('ask once for packages, and never again after "Always allow"', async () => {
    const p = k.project({}), install = (n: string) => shell(`python -m pip install --quiet --dry-run ${n}`)
    k.plays(install('six'), install('idna'), shell('npm install -g nothing-of-this; type .npmrc'), say('Done.'))
    const id = start(p.id), first = await waiting(id)
    expect(first.ask).toMatchObject({ reasons: ['It may install software.'], always: 'packages' })
    k.brain.reply({ id: first.ask!.id, decision: 'always' })
    // The second package needs no answer. Reading keys still does, and offers no "Always allow".
    await k.app.waitFor(() => k.tools(id).some((t) => t.ask && t.ask.id !== first.ask!.id), 40_000)
    const third = await waiting(id)
    expect([third.target, third.ask!.always]).toEqual(['npm install -g nothing-of-this; type .npmrc', undefined])
    k.brain.reply({ id: third.ask!.id, decision: 'deny' })
    await k.ended(id)
    expect(k.tools(id).map((t) => t.status)).toEqual(['done', 'done', 'denied'])
    expect(k.brain.projects().find((x) => x.id === p.id)!.packages).toBe('always')
    const log = k.brain.errorLog(id, ['Zorqel test'])
    expect(log).toContain('Command: npm install …')
    expect(log).toContain('Refused by the user or a rule')
    expect(log).not.toContain('nothing-of-this')
    expect(log).not.toContain(p.folder)
  })

  // Issue 1 on GitHub: the program could not install pygame by itself and then waited ten minutes for the Enter key.
  it('do not wait for a key that nobody can press, and say how packages are installed', async () => {
    const p = k.project({ 'game.py': "import sys\nprint('ERROR: No matching distribution found for pygame')\nprint('Please run this command yourself:  pip install pygame')\ninput('Press Enter to exit...')\n" }), began = Date.now()
    k.plays(shell('python game.py'), say('Done.'))
    const id = start(p.id)
    await k.ended(id)
    expect(Date.now() - began).toBeLessThan(30_000)
    const { output } = k.tools(id)[0]!
    expect(output).toContain('nobody can type here')
    expect(output).toContain('python -m pip install')
    expect(output).not.toContain('Stopped by Zorqel after')
  })

  it('have no internet, and a web site needs a yes, once or for always', async () => {
    const p = k.project({}), net = 'python -c "import socket; socket.create_connection((\'example.com\', 443), 5)"'
    k.plays(shell(net), { tool: 'shell', args: { command: 'echo reached', internet: ['https://Example.com/x'] } }, { tool: 'shell', args: { command: 'echo again', internet: ['example.com'] } }, { tool: 'shell', args: { command: 'echo no', internet: ['192.168.1.1'] } }, say('Done.'))
    const id = start(p.id), t = await waiting(id)
    expect(k.tools(id)[0]!.output).toContain('There is no internet in the sandbox')
    expect(t).toMatchObject({ target: 'echo reached', ask: { reasons: ['It wants to reach these web sites: example.com.'] } })
    expect(t.ask!.always).toBe('sites')
    k.brain.reply({ id: t.ask!.id, decision: 'always' })
    await k.ended(id)
    expect(k.tools(id).map((x) => x.status)).toEqual(['failed', 'done', 'done', 'denied'])
    expect(k.brain.projects().find((x) => x.id === p.id)!.sites).toEqual(['example.com'])
  })

  it('use the internet after the user switched it on, also in the middle of a task, and the model is told', async () => {
    const p = k.project({}), net = (say: string) => `python -c "import socket; socket.create_connection(('example.com', 443), 8); print('${say}')"`
    expect(k.brain.projects().find((x) => x.id === p.id)!.online, 'off until the user wants it').toBe(false)
    k.plays(shell(net('first')), () => { k.brain.updateProject({ id: p.id, online: true }); return shell(net('second')) }, { tool: 'shell', args: { command: net('third'), internet: ['example.com'] } }, say('Done.'))
    const id = start(p.id)
    await k.ended(id)
    expect(k.tools(id).map((x) => [x.status, !!x.ask])).toEqual([['failed', false], ['done', false], ['done', false]])
    expect(k.tools(id)[1]!.output).toContain('second')
    expect(JSON.stringify(k.toMain().at(-1).messages)).toContain('The user turned the internet on')
    k.plays(say('Done.'))
    await k.ended(start(p.id))
    expect(JSON.stringify(k.toMain().at(-1))).toContain('The user turned the internet on, so commands, tests and programs can use it')
  })

  it('do not run at all when the sandbox fails', async () => {
    const p = k.project({})
    await without({ fails: 'Broken for this test.' }, async () => {
      k.plays(shell('Set-Content one.txt x'), say('Done.'))
      const id = start(p.id)
      await k.ended(id)
      expect([p.has('one.txt'), k.tools(id)[0]!.status, k.tools(id)[0]!.ask]).toEqual([false, 'failed', undefined])
      expect(k.tools(id)[0]!.output).toContain('Broken for this test.')
    })
  })

  it('do not run without a sandbox, also with "always", and the user is told once', async () => {
    const p = k.project({})
    await without({ off: 'Windows is too old.' }, async () => {
      k.plays(shell('Set-Content one.txt x'), write('b.txt', 'fine'), say('Done.'))
      const id = start(p.id)
      await k.ended(id)
      expect([p.has('one.txt'), p.has('b.txt'), k.tools(id)[0]!.status]).toEqual([false, true, 'denied'])
      expect(k.notes(id).filter((n) => n.includes('Windows is too old.'))).toHaveLength(1)
    })
  })
})

it('file tools of the engine follow the same folder limits', async () => {
  const p = k.project({ 'a.txt': 'x' }), up = path.dirname(p.folder), secret = path.join(up, 'secret.txt')
  writeFileSync(secret, 'OUTSIDEMARK')
  k.plays(read(secret), write(path.join(up, 'new.txt'), 'x'), write('.git/hooks/pre-commit', 'x'), { tool: 'glob', args: { pattern: '*.txt', path: up } }, { tool: 'grep', args: { pattern: 'OUTSIDE', path: up } }, write('ok.txt', 'x'), say('Done.'))
  const id = start(p.id)
  await k.ended(id)
  expect(k.tools(id).map((t) => t.status)).toEqual(['denied', 'denied', 'denied', 'denied', 'denied', 'done'])
  expect(k.tools(id)[0]!.output).toContain('allows only the project folder')
  expect([existsSync(path.join(up, 'new.txt')), p.has('.git/hooks/pre-commit'), readFileSync(secret, 'utf8')]).toEqual([false, false, 'OUTSIDEMARK'])
  expect(JSON.stringify(k.toMain())).not.toContain('OUTSIDEMARK')
})

it('the engine can never use its own command tool', () => {
  const effect = (action: string) => RULES.findLast((r) => r.action === action || r.action === '*')!.effect
  expect([effect('shell'), effect('command'), effect('task'), effect('webfetch')]).toEqual(['deny', 'ask', 'deny', 'deny'])
  expect(decide({ action: 'engine_shell', resources: [], tool: 'engine_shell', input: { command: 'x' }, files: null, outside: false }, '.', { edits: 'always', shell: 'always', packages: 'always', commands: ['x'] }, true).effect).toBe('deny')
})
