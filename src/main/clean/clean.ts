import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { cpus, totalmem, uptime } from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import type { CleanInfo, CleanRun } from '../../shared/types'
import { insideFolder, isSecretFile } from '../brain/policy'
import type { Db } from '../db'
import { lookAt } from '../sandbox/pixels'
import { GUEST } from './guest'

/** What Zorqel needs from Windows. Tests bring their own. */
export interface Machine {
  /** Windows Home does not have it. */
  offered(): Promise<boolean>
  /** Windows Sandbox is installed. */
  on(): boolean
  /** null: ready for it. Otherwise what this PC lacks. */
  lacks(): Promise<string | null>
  /** Windows Sandbox that is open now, by number. */
  open(): Promise<string[]>
  start(config: string): void
  /** Ends exactly these. */
  close(ids: string[]): Promise<void>
  /** Shows the question of Windows for administrator rights. cancelled: the user said no there. */
  turnOn(): Promise<'done' | 'restart' | 'cancelled' | 'failed'>
}

const GUEST_RESULT = z.object({
  step: z.enum(['copying', 'starting', 'watching', 'finished']), windows: z.string().max(100).catch(''), started: z.boolean(), running: z.boolean(), exit: z.number().int().nullable().catch(null),
  windowTitles: z.preprocess(list, z.array(z.string().transform((s) => s.slice(0, 200))).max(20)), installed: z.preprocess(list, z.array(z.string().transform((s) => s.slice(0, 200))).max(20)), problems: z.preprocess(list, z.array(z.string().transform((s) => s.slice(0, 800))).max(10)),
  pictures: z.number().int().min(0).max(6), done: z.boolean()
})
/** PowerShell writes a list with one entry as the entry alone, and an empty one as null. */
function list(v: unknown): unknown { return v === null || v === undefined ? [] : Array.isArray(v) ? v : [v] }

const LEFT_OUT = ['node_modules', '.venv', 'venv', '.git', '__pycache__'], MAX = 3_000_000_000, FILE = /\.(exe|msi|html?)$/i
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Only the build goes in, and it cannot be changed from there. Only the results come out. */
export const config = (folder: string): string => `<Configuration>
  <Networking>Disable</Networking>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <PrinterRedirection>Disable</PrinterRedirection>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <MemoryInMB>4096</MemoryInMB>
  <MappedFolders>
${[['in', true], ['build', true], ['out', false]].map(([name, only]) => `    <MappedFolder><HostFolder>${xml(path.join(folder, String(name)))}</HostFolder><SandboxFolder>C:\\Zorqel\\${name}</SandboxFolder><ReadOnly>${only}</ReadOnly></MappedFolder>`).join('\n')}
  </MappedFolders>
  <LogonCommand><Command>powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File C:\\Zorqel\\in\\run.ps1</Command></LogonCommand>
</Configuration>
`

/** Finished programs in a project, the likeliest first. */
export function finished(folder: string): string[] {
  const found: { file: string; at: number; rank: number }[] = [], look = (at: string, depth: number) => {
    for (const d of readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, d.name)
      if (d.isDirectory()) { if (depth && !LEFT_OUT.includes(d.name.toLowerCase()) && !d.name.startsWith('.')) look(full, depth - 1); continue }
      if (!d.isFile() || !FILE.test(d.name) || /^(unins|elevate|vc_?redist|pip|python)/i.test(d.name)) continue
      const file = path.relative(folder, full).replaceAll('\\', '/')
      if (/\.html?$/i.test(file) && !/(^|\/)index\.html?$/i.test(file)) continue
      found.push({ file, at: statSync(full).mtimeMs, rank: (/\.html?$/i.test(file) ? 2 : 0) + (/^(dist|build|release|out|bin|publish)\//i.test(file) ? 0 : 1) })
    }
  }
  try { look(folder, 5) } catch { /* Nothing to offer. */ }
  return found.sort((a, b) => a.rank - b.rank || b.at - a.at).slice(0, 12).map((f) => f.file)
}
export const isInstaller = (file: string): boolean => /\.msi$/i.test(file) || /setup|install/i.test(path.basename(file))

/** Tests a finished program on a Windows that has nothing else on it. Only when the user asks for it. */
export class CleanTest {
  private run: CleanRun | null = null
  private closing = false
  private work: Promise<void> = Promise.resolve()
  /** How long Windows Sandbox may take until its first sign of life, and how often Zorqel looks. */
  patience = 240_000
  every = 500
  /** How long it may take to shut down before Zorqel closes it. */
  goodbye = 30_000

  constructor(private db: Db, private machine: Machine, private folder: string, private emit: (run: CleanRun) => void, private booted: () => number = () => Math.round(Date.now() / 1000 - uptime())) {
    // Nothing of an earlier test is of use.
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  }

  private get waiting(): { projectId: string; file: string; boot: number } | null { const r = this.db.get("SELECT value FROM settings WHERE key = 'clean'"); return r ? JSON.parse(r.value) : null }
  private wait(v: { projectId: string; file: string; boot: number } | null): void { if (v) this.db.run("INSERT OR REPLACE INTO settings VALUES ('clean', ?)", JSON.stringify(v)); else this.db.run("DELETE FROM settings WHERE key = 'clean'") }
  /** The clock can move by a few seconds, a restart moves this by more. */
  private restarted(boot: number): boolean { return Math.abs(this.booted() - boot) > 60 }

  async info(project: { id: string; folder: string }): Promise<CleanInfo> {
    const offered = await this.machine.offered(), w = this.waiting, restart = !!w && !this.restarted(w.boot), on = offered && this.machine.on() && !restart
    return { offered, on, restart, lacks: offered && !on && !restart ? await this.machine.lacks() : null, files: finished(project.folder), waiting: w?.projectId === project.id ? w.file : null, run: this.run?.projectId === project.id ? this.run : null, elsewhere: this.busy && this.run?.projectId !== project.id }
  }
  /** A test that waited for a restart, once Windows Sandbox is there. */
  async ready(): Promise<{ projectId: string; file: string } | null> { const w = this.waiting; return w && this.restarted(w.boot) && this.machine.on() ? { projectId: w.projectId, file: w.file } : null }
  forget(): void { this.wait(null) }

  /** Returns what happened. Windows itself asks for administrator rights, and Zorqel stays without them. */
  async turnOn(projectId: string, file: string, mark: () => void): Promise<'restart' | 'ready' | 'cancelled'> {
    const r = await this.machine.turnOn()
    if (r === 'cancelled') return r
    if (r === 'failed') throw new Error('Windows could not turn on Windows Sandbox. Open "Turn Windows features on or off" in the Start menu and look there. On a PC of a company, its rules may forbid it.')
    // So the uninstaller can offer to turn it off again.
    mark()
    // Windows needs the restart also when it does not say so, because the program works only after it.
    if (r === 'done' && this.machine.on()) return 'ready'
    this.wait({ projectId, file, boot: this.booted() })
    return 'restart'
  }

  private get busy(): boolean { return !!this.run && !['finished', 'failed'].includes(this.run.state) }
  private change(part: Partial<CleanRun>): void { if (this.run) { Object.assign(this.run, part); this.emit({ ...this.run }) } }

  async start(project: { id: string; folder: string }, file: string, stay: boolean): Promise<void> {
    if (this.busy) throw new Error('A clean test is already running.')
    const full = path.resolve(project.folder, file)
    if (!insideFolder(project.folder, full) || !existsSync(full) || !lstatSync(full).isFile() || !FILE.test(full)) throw new Error('Choose a program (.exe), an installer (.msi or .exe) or a page (.html) in the project folder.')
    if (!(await this.machine.offered()) || !this.machine.on()) throw new Error('Windows Sandbox is not turned on.')
    if ((await this.machine.open()).length) throw new Error('Windows Sandbox is already open, and Windows allows only one. Close it first. Zorqel does not close it, because it may hold something of yours.')
    this.wait(null)
    this.closing = false
    const id = randomUUID(), at = path.join(this.folder, id)
    this.run = { projectId: project.id, file: path.relative(project.folder, full).replaceAll('\\', '/'), state: 'copying', stay, at: Date.now(), windows: '', started: false, running: false, exit: null, windowTitles: [], installed: [], problems: [], pictures: [], verdict: '' }
    this.change({})
    this.work = this.go(project.folder, full, at, stay).catch((e: Error) => this.change({ state: 'failed', verdict: e.message })).finally(() => { try { rmSync(at, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }) } catch { /* The next start removes it. */ } })
  }

  /** The folder of the program, without what belongs to the development. */
  private stage(project: string, full: string, to: string): string {
    const from = path.dirname(full)
    let bytes = 0
    cpSync(from, to, {
      recursive: true, filter: (f) => {
        if (f === from) return true
        const s = lstatSync(f, { throwIfNoEntry: false })
        if (!s || s.isSymbolicLink() || isSecretFile(f) || LEFT_OUT.includes(path.basename(f).toLowerCase())) return false
        if ((bytes += s.isFile() ? s.size : 0) > MAX) throw new Error(`The folder of the program is larger than 3 GB. Put the finished program into a folder of its own, for example ${path.join(path.basename(project), 'dist')}.`)
        return true
      }
    })
    return path.basename(full)
  }

  private async go(project: string, full: string, at: string, stay: boolean): Promise<void> {
    for (const d of ['in', 'build', 'out']) mkdirSync(path.join(at, d), { recursive: true })
    const file = this.stage(project, full, path.join(at, 'build'))
    writeFileSync(path.join(at, 'in', 'run.ps1'), `\ufeff${GUEST}`)
    writeFileSync(path.join(at, 'in', 'job.json'), JSON.stringify({ file, seconds: 20, stay, pictures: true, shutdown: true, place: 'C:\\Users\\WDAGUtilityAccount\\Desktop' }))
    const wsb = path.join(at, 'test.wsb')
    writeFileSync(wsb, config(at))
    if (this.closing) return this.change({ state: 'finished', verdict: 'You stopped the test.' })
    this.machine.start(wsb)
    this.change({ state: 'booting' })
    const began = Date.now()
    let mine: string[] = [], last = 0, gone = 0, seen = false
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, this.every))
        const r = this.read(path.join(at, 'out'))
        if (r) { seen = true; this.change({ state: r.done ? 'closing' : 'running', ...r }) }
        if (Date.now() - last > 3000 || !mine.length) {
          last = Date.now()
          const open = await this.machine.open()
          if (open.length) { mine = open; gone = 0 } else if (mine.length && ++gone > 1) break // The user closed it.
        }
        if (r?.done || this.closing) break
        if (!seen && Date.now() - began > this.patience) throw new Error('Windows Sandbox did not answer. It may be updating itself: open it once from the Start menu, wait until its desktop appears, close it, and try again. It also needs virtualization, which is turned on in the firmware (BIOS) of the PC.')
      }
      // The guest takes a last look and shuts down.
      writeFileSync(path.join(at, 'in', 'close'), '')
      this.change({ state: 'closing' })
      const until = Date.now() + this.goodbye
      while (Date.now() < until && (await this.machine.open()).some((x) => mine.includes(x))) await new Promise((r) => setTimeout(r, this.every))
      const r = this.read(path.join(at, 'out'))
      if (r) this.change(r)
    } finally {
      const left = (await this.machine.open()).filter((x) => mine.includes(x))
      if (left.length) await this.machine.close(left)
    }
    this.change({ state: 'finished', verdict: this.judge(seen) })
  }

  /** Everything in this folder was written by a program under test, so it is checked like a stranger's letter. */
  private read(out: string): Omit<CleanRun, 'projectId' | 'file' | 'state' | 'stay' | 'at' | 'verdict'> & { done: boolean } | null {
    const safe = (name: string, max: number): Buffer | null => { try { const f = path.join(out, name), s = lstatSync(f); return s.isFile() && !s.isSymbolicLink() && s.size <= max ? readFileSync(f) : null } catch { return null } }
    const raw = safe('result.json', 200_000)
    if (!raw) return null
    let parsed
    try { parsed = GUEST_RESULT.safeParse(JSON.parse(raw.toString('utf8').replace(/^\ufeff/, ''))) } catch { return null }
    if (!parsed.success) return null
    const { step: _s, pictures: n, ...r } = parsed.data, pictures = Array.from({ length: n }, (_, i) => safe(`picture-${i + 1}.png`, 30_000_000)).flatMap((p) => (p && lookAt(p) ? [`data:image/png;base64,${p.toString('base64')}`] : []))
    return { ...r, pictures }
  }

  private judge(seen: boolean): string {
    const r = this.run!
    if (!seen) return 'The test ended before the program was started.'
    if (!r.started) return 'It did not start on a clean Windows.'
    if (r.problems.length) return 'It started, but Windows reported problems.'
    if (r.installed.length) return `It installed: ${r.installed.join(', ')}.`
    if (r.exit !== null && r.exit !== 0) return `It started and ended with exit code ${r.exit}. That usually means an error.`
    if (r.exit === 0) return 'It started and ended normally.'
    return r.running ? 'It started on a clean Windows and was still running at the end.' : 'It was opened on a clean Windows. Look at the pictures.'
  }

  /** The user ends it. */
  async stop(): Promise<void> { this.closing = true; await this.work }
  async dispose(): Promise<void> { if (this.busy) await Promise.race([this.stop(), new Promise((r) => setTimeout(r, 6000))]) }
}

/** What Microsoft asks for: 4 GB of memory, two processor cores, 1 GB free. */
export function hardware(virtual: boolean | null, free: number): string | null {
  if (totalmem() < 3.7e9) return 'Windows Sandbox needs at least 4 GB of memory.'
  if (cpus().length < 2) return 'Windows Sandbox needs a processor with at least two cores.'
  if (free < 1.2e9) return 'Windows Sandbox needs at least 1 GB of free disk space.'
  if (virtual === false) return 'Virtualization is turned off on this PC. It is turned on in the firmware settings (BIOS or UEFI), which appear when a certain key is pressed while the PC starts. The maker of the PC describes it.'
  return null
}
