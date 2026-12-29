import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Brain } from '../src/main/brain/brain'
import type { Toolbox } from '../src/main/setup/toolbox'
import type { ToolId } from '../src/shared/types'
import type { Get } from '../src/main/brain/downloads'
import type { NewPage } from '../src/main/sandbox/trial'
import { OpenCodeEngine } from '../src/main/brain/opencode'
import { BRAIN_DEFAULTS } from '../src/shared/brain'
import type { BrainSettings, Decision, Step, Task, ToolStep } from '../src/shared/types'
import { advice, isMain, isRescue, KEY, startFake, type Play } from './fake-server'
import { testBox } from './box'
import { makeApp } from './setup'

export const write = (file: string, content: string): Play => ({ tool: 'write', args: { path: file, content } })
export const read = (file: string): Play => ({ tool: 'read', args: { path: file } })
export const shell = (command: string): Play => ({ tool: 'shell', args: { command, description: 'd' } })
export const say = (text: string): Play => ({ text })

// The engine takes the shell from this variable, which only exists when the tests start from Git Bash. The app gets PowerShell, so the tests do too.
delete process.env.SHELL

/** Brain with the real OpenCode, scripted models and projects in a temporary folder. */
export async function brainKit(name: string) {
  // The same scripted server under an internet address, so it counts as cloud.
  const CLOUD = 'https://cloud.example.com', fake = await startFake(), app = makeApp({ fetch: ((u: string | URL, init?: RequestInit) => fetch(String(u).replace(CLOUD, fake.url), init)) as typeof fetch }), root = mkdtempSync(path.join(tmpdir(), `zorqel-${name}-`))
  const main = await app.connect(`${fake.url}/v1`, 'small-model.gguf'), connectionId = app.connections.model(main).connectionId
  const cloud = await app.connect(`${CLOUD}/v1`, 'small-model.gguf', 'custom', KEY)
  app.db.run('UPDATE models SET price_in = 1, price_out = 2 WHERE id = ?', cloud)
  const add = (modelId: string) => app.connections.addModel({ connectionId, modelId }).id
  const helper = add('helper'), strong = add('strong'), kit = { settings: { ...BRAIN_DEFAULTS, askFirst: false } as BrainSettings, box: testBox(app.dir), page: null as NewPage | null, get: (async () => { throw new Error('No internet in tests.') }) as Get, /** Set before a task starts. Without it, every tool counts as there. */ toolbox: null as Toolbox | null }
  const make = () => new Brain(app.db, app.connections, app.gateway, new OpenCodeEngine(path.resolve('vendor/opencode/opencode.exe'), path.join(app.dir, 'engine')), app.dir, (e) => { app.events.push(e) }, undefined, () => kit.settings, app.mcp, kit.box, (...a) => { if (!kit.page) throw new Error('No browser in this test.'); return kit.page(...a) }, (...a) => kit.get(...a), { has: (i: ToolId) => kit.toolbox?.has(i) ?? true, paths: () => kit.toolbox?.paths() ?? [], list: () => kit.toolbox!.list(), get: (i: ToolId, x?: AbortSignal) => kit.toolbox!.get(i, x) } as unknown as Toolbox)
  let brain = make(), n = 0
  const task = (id: string): Task => brain.tasks().find((t) => t.id === id)!
  return {
    fake, app, main, helper, strong, cloud, kit, get brain() { return brain }, task,
    async restart() { await brain.dispose(); brain = make() },
    /** Everything is allowed here, so only rescue mode and step mode can hold a step back. */
    project(files: Record<string, string>) {
      const folder = path.join(root, `p${n++}`)
      mkdirSync(folder)
      for (const [f, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(folder, f)), { recursive: true }); writeFileSync(path.join(folder, f), text) }
      const { id } = brain.addProject({ folder, localOnly: false })
      brain.updateProject({ id, edits: 'always', shell: 'always' })
      return { id, folder, has: (f: string) => existsSync(path.join(folder, f)), read: (f: string) => readFileSync(path.join(folder, f), 'utf8') }
    },
    /** What the main model does, one entry per call. A function sees the request. */
    plays(...list: (Play | ((body: any) => Play))[]) { let at = 0; fake.main = (b) => { const p = list[at++]; return p === undefined ? { text: 'All done.' } : typeof p === 'function' ? p(b) : p } },
    ended: async (id: string) => { await app.waitFor(() => !['running', 'waiting'].includes(task(id).state), 40_000) },
    asked: async (id: string): Promise<Decision> => { await app.waitFor(() => !!task(id).decision || !['running', 'waiting'].includes(task(id).state), 40_000); return task(id).decision! },
    tools: (id: string) => brain.steps(id).filter((s): s is Step & ToolStep => s.kind === 'tool'),
    notes: (id: string) => brain.steps(id).flatMap((s) => (s.kind === 'note' ? [s.text] : [])),
    toMain: () => fake.seen.filter((s) => isMain(s.body)).map((s) => s.body),
    /** What the rescue model was sent. */
    reports: () => fake.seen.filter((s) => isRescue(s.body)).map((s) => s.body),
    form: (tool: string) => fake.seen.filter((s) => s.body?.tools?.some((t: any) => t.function.name === tool)).map((s) => s.body),
    /** The newest user message in a request: what Zorqel just told the model. */
    told: (b: any): string => { const m = [...b.messages].reverse().find((x: any) => x.role === 'user'); return typeof m.content === 'string' ? m.content : m.content.map((c: any) => c.text).join('') },
    async after(failed: boolean, label: string) {
      const t = brain.tasks()[0]
      if (failed && t) console.error(label, JSON.stringify({ state: t.state, phase: t.phase, parts: t.parts, decision: t.decision, steps: brain.steps(t.id).map((s) => (s.kind === 'tool' ? `${new Date(s.at).toISOString().slice(17, 23)} ${s.ms ?? ""}ms ${s.tool} ${s.target} ${s.status} ${s.output.slice(0, 160)}` : `${new Date(s.at).toISOString().slice(17, 23)} ${s.kind}: ${s.text.slice(0, 300)}`)), rescues: brain.panel(t.id).rescues.list.map((r) => ({ ...r, report: '' })), final: brain.panel(t.id).final }, null, 1).slice(0, 9000))
      for (const x of brain.tasks()) if (['running', 'waiting'].includes(x.state)) await brain.stop(x.id)
      kit.toolbox = null; fake.main = undefined; fake.forms = {}; fake.seen.length = 0; fake.rescue = () => advice(); fake.final = () => ({ text: '{"failures": []}' }); kit.settings = { ...BRAIN_DEFAULTS, askFirst: false }
    },
    async close() { await brain.dispose(); await app.close(); await fake.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
  }
}
