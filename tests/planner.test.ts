import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ProjectReader } from '../src/main/brain/reader'
import { runPlanner } from '../src/main/brain/planner'
import type { GatewayEvent, GatewayRequest } from '../src/main/gateway'

const root = mkdtempSync(path.join(tmpdir(), 'zorqel-reviewer-')), folder = path.join(root, 'app')
const files: Record<string, string> = { 'src/a.js': 'const a = 1\nexport function run() { return a }\n', '.env': 'TOKEN=topsecret\n', '.env.example': 'TOKEN=\n', '.git/config': 'url = https://user:topsecret@host\n', 'keys/server.pem': 'topsecret', 'node_modules/x/i.js': 'const a = 1' }
beforeAll(() => {
  for (const [f, t] of Object.entries(files)) { mkdirSync(path.dirname(path.join(folder, f)), { recursive: true }); writeFileSync(path.join(folder, f), t) }
  writeFileSync(path.join(root, 'outside.txt'), 'topsecret')
  mkdirSync(path.join(root, 'other')); writeFileSync(path.join(root, 'other/x.txt'), 'topsecret')
  execFileSync('cmd', ['/c', 'mklink', '/J', path.join(folder, 'link'), path.join(root, 'other')])
})
afterAll(() => rmSync(root, { recursive: true, force: true }))
const state = () => readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => { const p = path.join(f.parentPath, f.name); return `${p} ${createHash('sha256').update(readFileSync(p)).digest('hex')}` }).sort()

type Call = { name: string; args: unknown }
/** A model that plays the given replies and keeps what it was sent. */
function model(...replies: (Call[] | string)[]) {
  const sent: Omit<GatewayRequest, 'modelRef'>[] = []
  const ask = async function* (q: Omit<GatewayRequest, 'modelRef'>): AsyncGenerator<GatewayEvent> {
    sent.push(structuredClone(q))
    const r = replies[sent.length - 1] ?? []
    if (typeof r === 'string') yield { type: 'text', text: r }
    yield { type: 'done', calls: typeof r === 'string' ? [] : r.map((c, i) => ({ id: `c${sent.length}${i}`, name: c.name, args: typeof c.args === 'string' ? c.args : JSON.stringify(c.args) })), usage: { input: 1, output: 1, cost: null }, cutOff: false, wire: null }
  }
  return { sent, ask, run: () => runPlanner(ask, { briefing: 'b', reader: new ProjectReader(folder), maxSteps: 14 }) }
}
const steps = [{ title: 't', goal: 'g', test: 'npm test' }], done: Call = { name: 'submit_steps', args: { steps } }

describe('a planner can only read', () => {
  it('offers no tool that changes anything', async () => {
    const m = model([done])
    await m.run()
    expect(m.sent[0]!.tools.map((t) => t.name)).toEqual(['list_files', 'read_file', 'search_files', 'submit_steps'])
  })

  it('changes nothing, whatever a hostile planner asks for', async () => {
    const before = state()
    const names = ['write', 'edit', 'write_file', 'edit_file', 'shell', 'bash', 'run', 'delete_file', 'patch', 'read_file; rm', '__proto__', 'constructor', 'toString', 'hashes', 'resolve', 'each']
    const args = [{ path: 'src/a.js', content: 'hacked', text: 'x' }, { command: 'del /q src', path: '../outside.txt' }, { path: 'src/a.js', oldString: 'a', newString: 'b' }]
    const m = model(names.flatMap((name) => args.map((a) => ({ name, args: a }))), [{ name: 'read_file', args: 'not json' }, { name: 'read_file', args: { path: { toString: 'x' } } }, { name: 'search_files', args: { text: ['x'], path: 5 } }], [done])
    await m.run()
    expect(state()).toEqual(before)
    for (const r of (m.sent[1]!.turns.at(-1) as any).results) expect(r).toMatchObject({ failed: true, text: expect.stringContaining('does not exist') })
  })

  it('imports nothing that could write or run', () => {
    for (const f of ['reader.ts', 'planner.ts', 'rescue.ts']) {
      const code = readFileSync(`src/main/brain/${f}`, 'utf8')
      expect(code, f).not.toMatch(/child_process|fs\/promises|writeFile|appendFile|unlink|rmSync|rename|mkdir|copyFile|createWriteStream|openSync|\beval\b|new Function/)
    }
  })

  it('keeps secrets, version data and everything outside the folder from planners', async () => {
    const paths = ['.env', '.ENV', './src/../.env', 'keys/server.pem', '.git/config', '.git', '../outside.txt', path.join(root, 'outside.txt'), 'link/x.txt', 'link', '..', 'C:\\Windows\\win.ini']
    const m = model([...paths.map((p) => ({ name: 'read_file', args: { path: p } })), ...paths.map((p) => ({ name: 'list_files', args: { path: p } })), { name: 'search_files', args: { text: 'topsecret' } }, { name: 'search_files', args: { text: 'topsecret', path: 'link' } }, { name: 'list_files', args: {} }, { name: 'read_file', args: { path: '.env.example' } }], [done])
    await m.run()
    const all = JSON.stringify(m.sent[1]!.turns.at(-1))
    expect(all).not.toContain('topsecret')
    const list = (m.sent[1]!.turns.at(-1) as any).results.at(-2).text.split('\n')
    expect(list).toContain('src/'); expect(list).toContain('.env.example'); expect(list).not.toContain('.env')
  })
})

describe('the answer of a planner', () => {
  it('reads files, then hands in the steps', async () => {
    const m = model([{ name: 'read_file', args: { path: 'src/a.js' } }, { name: 'search_files', args: { text: 'RUN()' } }], [done])
    expect(await m.run()).toEqual({ steps })
    const [read, search] = (m.sent[1]!.turns.at(-1) as any).results
    expect(read.text).toContain('1: const a = 1')
    expect(search.text).toBe('src/a.js:2: export function run() { return a }')
  })

  it('accepts JSON in plain text, asks once for the right form, and gives up on nonsense', async () => {
    expect(await model(`Here:\n\`\`\`json\n${JSON.stringify({ steps })}\n\`\`\``).run()).toEqual({ steps })
    expect(await model('Looks good!', [done]).run()).toEqual({ steps })
    expect(await model([{ name: 'submit_steps', args: { steps: [{ title: 'x' }] } }], [done]).run()).toEqual({ steps })
    await expect(model('no', 'still no').run()).rejects.toThrow('agreed form')
    await expect(model(...Array(20).fill([{ name: 'list_files', args: {} }])).run()).rejects.toThrow('used all its steps')
  })
})
