import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { freemem } from 'node:os'
import path from 'node:path'
import type { Monitor, StrataOffer, StrataPhase, StrataState } from '../../shared/types'
import type { FetchLike } from '../providers/common'
import { download, hashOf } from './download'
import { amount, freeSpace, judge, readHardware, type Hardware, type Verdict } from './hardware'
import { NOTHING, readTelemetry } from './monitor'
import { pickPackages, readFeed, RELEASES, type Release } from './release'

/** The one model of the first version. The address names a fixed revision, and the checksums are Hugging Face's own for it. */
export const MODEL = {
  name: 'Qwen4 35B A3B', by: 'Qwen, made smaller by Unsloth', licence: 'Apache 2.0', page: 'https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF',
  from: 'https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/3260a77d6f04ad2a5b227b1915b6a1d148140fad/UD-IQ4_XS/',
  family: 'qwen4-35b-a3b', build: 'UD-IQ4_XS', context: 131_072,
  files: [
    { name: 'Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf', size: 20_516_282_464, sha256: '9ac1d6d207656af457571f7acd06896f0af1a71c40cd14ea1c99d2c1d2bd1832' },
    { name: 'Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf', size: 11_520_258_240, sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' }
  ]
}
export type ModelOffer = typeof MODEL

/** Where the model's files are. */
interface Place { folder: string; /** Zorqel downloaded them. Others are only read, and never deleted. */ own: boolean }
interface Saved {
  current: string | null; previous: string | null; levels: Record<string, number>; model: Place | null
  /** An installation began and is not done. */
  pending: boolean
  /** Loads by itself when it is needed. The user's own Stop ends that. */
  on: boolean
  idleMinutes: number
  /** Files with the right checksum, by size and time, so 30 GB are not read again each time. */
  checked: Record<string, string>
}

/** Tried one after the other when memory runs out. The first is what Strata chose itself. */
const LEVELS: Record<string, number>[] = [{}, { '--vram-reserve-mib': 2048, '--kv-resident': 16_384 }, { '--vram-reserve-mib': 2048, '--kv-resident': 16_384, '--max-context': 65_536 }, { '--vram-reserve-mib': 3072, '--kv-resident': 8192, '--max-context': 32_768 }]
const NO_MEMORY = /out of memory|OutOfMemory|bad_alloc|not enough (free )?(vram|ram|memory)|cannot allocate|memory allocation failed|paging file/i
/** Windows allows 259 letters in a path, and the longest one inside of the engine's folder has 198. */
const LONGEST = 60
/** Packages, unpacked engine and prepared data, with some room. */
const ENGINE_NEEDS = 4 * 1024 ** 3
const OWN_FOLDER = 'Zorqel models'
const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')

export interface StrataOptions {
  releases?: Release[]; model?: ModelOffer; hardware?: () => Promise<Hardware>
  /** The program that runs Strata's files. It brings its own Python. */
  python?: (program: string) => string
  /** How long a start may take. */
  startMs?: number; pause?: number
  /** Where the model goes when the user chooses nothing. */
  models?: string
  /** Something works with the model, also when it does not answer right now. */
  busy?: () => boolean
  free?: (folder: string) => Promise<number>
  /** Tests make a minute shorter. */
  minuteMs?: number
}

/**
 * Installs, starts and stops Strata. Zorqel is in control: only the engine and its API server are used.
 * Each version has a folder of its own with everything it writes, so a Strata that the user installed is never found or changed.
 */
export class Strata {
  onChange: (state: StrataState) => void = () => {}
  /** One answer and one tool call after installing. Goes through the gateway like every other call. */
  prove: () => Promise<void> = async () => {}
  /** After each start, before it counts as ready. The context may be smaller than the last time. */
  onStarted: () => Promise<void> = async () => {}
  onRemoved: () => Promise<void> = async () => {}
  private phase: StrataPhase
  private text = ''
  private done = 0
  private total = 0
  private pace = { text: '', at: 0, done: 0 }
  private saved: Saved
  private child: ChildProcess | null = null
  private secret = ''
  private live: { baseUrl: string; apiKey: string } | null = null
  private log: string[] = []
  private work: AbortController | null = null
  private installing = false
  private loading: Promise<void> | null = null
  private unloading: Promise<void> | null = null
  private active = 0
  private lastUse = Date.now()
  private seen: { at: number; of: string; what: Promise<ReturnType<typeof readTelemetry> | null> } | null = null
  private timer: NodeJS.Timeout
  private closed = false
  private releases: Release[]
  private model: ModelOffer

  constructor(private root: string, private fetch: FetchLike, private options: StrataOptions = {}) {
    this.releases = options.releases ?? RELEASES
    this.model = options.model ?? MODEL
    this.saved = this.read()
    this.phase = this.rest()
    this.timer = setInterval(() => this.look(), Math.min(15_000, options.minuteMs ?? 15_000))
    this.timer.unref()
  }

  /** Where the model answers now. The key is new for each start, and only in memory. */
  address(): { baseUrl: string; apiKey: string } | null { return this.live }
  state(): StrataState {
    const { current, previous, model, levels, idleMinutes } = this.saved, newest = this.releases[0]!.version, ms = Date.now() - this.pace.at, got = this.done - this.pace.done
    return {
      phase: this.phase, name: this.model.name, version: current, previous, newer: current && current !== newest && previous !== newest ? newest : null, text: this.text, done: this.done, total: this.total,
      left: this.total && ms > 3000 && got > 0 ? Math.round(((this.total - this.done) * ms) / got / 1000) : null,
      lowered: !!current && !!levels[current], folder: model?.folder ?? null, own: !!model?.own, idleMinutes
    }
  }
  /** The last lines of the server, for the error log. They hold no conversations and no key. */
  lines(): string[] { return [...this.log] }

  private set(phase: StrataPhase, text = '', done = 0, total = 0): void {
    if (text !== this.pace.text) this.pace = { text, at: Date.now(), done }
    if (phase === 'ready') this.lastUse = Date.now()
    Object.assign(this, { phase, text, done, total })
    if (!this.closed) this.onChange(this.state())
  }
  /** What it is while nothing runs. */
  private rest(): StrataPhase { return this.saved.current ? (this.saved.on ? 'asleep' : 'stopped') : this.saved.pending ? 'paused' : 'none' }
  private folder(version: string): string { return path.join(this.root, version) }
  private installed(version: string | null | undefined): version is string { return !!version && this.releases.some((r) => r.version === version) && existsSync(path.join(this.folder(version), 'ready.json')) }
  private read(): Saved {
    let s: Partial<Saved> = {}
    try { s = JSON.parse(readFileSync(path.join(this.root, 'state.json'), 'utf8')) } catch { /* Nothing is installed. */ }
    return { current: this.installed(s.current) ? s.current : null, previous: this.installed(s.previous) ? s.previous : null, levels: s.levels ?? {}, model: s.model ?? null, pending: !!s.pending, on: s.on ?? true, idleMinutes: s.idleMinutes ?? 15, checked: s.checked ?? {} }
  }
  private write(part: Partial<Saved>): void {
    Object.assign(this.saved, part)
    mkdirSync(this.root, { recursive: true })
    const file = path.join(this.root, 'state.json')
    writeFileSync(`${file}.new`, JSON.stringify(this.saved))
    renameSync(`${file}.new`, file)
  }

  // ---- before the installation ----

  /** Looks at this PC. Nothing is changed. */
  async check(): Promise<Verdict> { return judge(await this.pc(), this.size()) }
  private pc(): Promise<Hardware> { return (this.options.hardware ?? (() => readHardware(this.root)))() }
  private size(): number { return this.model.files.reduce((n, f) => n + f.size, 0) }
  /** What is still to be downloaded into a folder. */
  private missing(folder: string): number {
    return this.model.files.reduce((n, f) => {
      const at = path.join(folder, f.name), have = [at, `${at}.part`].find((p) => existsSync(p))
      return n + Math.max(0, f.size - (have ? statSync(have).size : 0))
    }, 0)
  }
  /** Why it does not fit there, or null. The model may go to another drive than the engine. */
  private async problem(place: Place, onEngineDrive: number): Promise<string | null> {
    if (path.join(this.folder(this.releases[0]!.version), 'c').length > LONGEST) return `Zorqel's folder ${this.root} has a name that is too long for the engine. Windows allows only a certain length.`
    const drive = (p: string) => path.parse(path.resolve(p)).root, model = place.own ? this.missing(place.folder) : 0, engine = this.installed(this.releases[0]!.version) ? 0 : ENGINE_NEEDS
    const same = drive(place.folder).toLowerCase() === drive(this.root).toLowerCase(), needs = [{ at: this.root, bytes: engine + (same ? model : 0), free: onEngineDrive }]
    if (!same && model) needs.push({ at: place.folder, bytes: model, free: await (this.options.free ?? freeSpace)(place.folder).catch(() => 0) })
    const short = needs.find((n) => n.free < n.bytes)
    return short ? `There is not enough space on drive ${drive(short.at)} ${amount(short.bytes)} are needed, and ${amount(short.free)} are free.` : null
  }
  private complete(folder: string): boolean { return this.model.files.every((f) => { try { return statSync(path.join(folder, f.name)).size === f.size } catch { return false } }) }
  /** The folder with all files of the model, by name and size: this one, or one a little below it. Only looks. */
  private locate(folder: string): string | null {
    // Hugging Face keeps the data in "blobs", and the files with their names next to it in "snapshots".
    let level = [path.basename(folder).toLowerCase() === 'blobs' ? path.dirname(folder) : folder]
    for (let depth = 0, seen = 0; depth < 5 && level.length; depth++) {
      const next: string[] = []
      for (const dir of level) {
        if (this.complete(dir)) return dir
        if (++seen > 500) return null
        try { for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && e.name !== OWN_FOLDER) next.push(path.join(dir, e.name)) } catch { /* Not allowed to look there. */ }
      }
      level = next
    }
    return null
  }
  /** What a chosen folder means. Files that are already there are used, also when the user was about to download them. */
  choose(folder: string, reuse: boolean): { folder: string; reuse: boolean } {
    const found = this.locate(folder)
    if (found) return { folder: found, reuse: true }
    if (reuse) throw new Error(`The model was not found in ${folder}. Zorqel looks for ${this.model.files.map((f) => f.name).join(' and ')}, complete and with exactly these names.`)
    // A folder of its own, so deleting the model never touches anything else.
    return { folder: path.join(folder, OWN_FOLDER), reuse: false }
  }
  /** Everything the user should know before the installation. */
  async offer(folder: string | null, reuse: boolean): Promise<StrataOffer> {
    const pc = await this.pc(), { level, tested, reason, use } = judge(pc, this.size()), release = this.releases[0]!, { name, by, licence, page } = this.model
    const at = folder ?? (this.saved.model?.own ? this.saved.model.folder : this.options.models ?? path.join(this.root, 'models'))
    return {
      level, tested, reason, problem: await this.problem({ folder: at, own: !reuse }, pc.free), folder: at, home: this.root, needs: ENGINE_NEEDS,
      model: { name, by, licence, page, size: reuse ? 0 : this.missing(at) },
      engine: { name: `Strata ${release.version}`, by: 'the Strata project', licence: use?.backend === 'cuda' ? 'MIT, and its parts by NVIDIA have their own licence' : 'MIT, and its parts by AMD have MIT and similar licences', page: 'https://github.com/Niko1221/Strata', size: (use && release.sizes[use.variant || use.backend]) ?? null }
    }
  }

  /** Runs one thing at a time. A second one is refused and not put in a queue. */
  private async only<T>(run: (signal: AbortSignal) => Promise<T>, installing = false): Promise<T> {
    if (this.closed) throw new Error('Zorqel is closing.')
    if (this.work) throw new Error('The built-in model is busy. Wait until this step is done, or stop it.')
    const work = (this.work = new AbortController())
    this.installing = installing
    try { return await run(work.signal) } finally { this.work = null }
  }

  // ---- installing ----

  /** Without a choice it goes on with the last one. Also gets a newer version of the engine. */
  install(choice?: { folder: string; reuse: boolean }): Promise<void> {
    return this.only(async (signal) => {
      const release = this.releases[0]!, old = this.saved.current
      if (old === release.version) throw new Error('This version is already installed.')
      const home = this.folder(release.version), wasReady = !!this.live
      try {
        this.set('installing', 'Checking this PC')
        const pc = await this.pc(), verdict = judge(pc, this.size()), place = choice ? { folder: path.resolve(choice.folder), own: !choice.reuse } : this.saved.model
        if (!place) throw new Error('Choose where the model goes first.')
        if (!verdict.use || verdict.level === 'too_big') throw new Error(verdict.reason)
        if (!place.own) this.find(place.folder)
        const short = await this.problem(place, pc.free)
        if (short) throw new Error(short)
        this.write({ model: place, pending: true })
        await this.files(place, signal)
        await this.get(release, verdict.use, home, signal)
        await this.prepare(release, place.folder, home, signal)
        // The version before stays in use until the new one has answered.
        await this.end()
        await this.begin(release.version, signal)
        this.set('starting', 'Testing one answer and one tool call')
        await this.prove()
        signal.throwIfAborted()
        this.write({ current: release.version, previous: old, pending: false, on: true })
        // They are unpacked, and take almost 1 GB.
        for (const f of readdirSync(path.join(home, 'feed'))) if (!f.startsWith('strata-feed.json')) rmSync(path.join(home, 'feed', f), { force: true })
        this.set('ready')
      } catch (e) {
        await this.end()
        const why = signal.aborted ? 'Stopped. What is already downloaded stays, so it can go on later.' : (e as Error).message
        rmSync(path.join(home, 'ready.json'), { force: true })
        this.set(signal.aborted || old ? this.rest() : 'failed', why)
        // The old version goes on, and the page still says why the new one did not work.
        if (old && wasReady && !signal.aborted && !this.closed) await this.run(old, signal).then(() => this.set('ready', why), () => {})
        throw new Error(why)
      }
    }, true)
  }

  private find(folder: string): void {
    for (const f of this.model.files) {
      const at = path.join(folder, f.name)
      if (!existsSync(at) || statSync(at).size !== f.size) throw new Error(`The model file ${f.name} is missing or not complete in ${folder}.`)
    }
  }
  /** Gets the model's files, or checks those of the user. */
  private async files(place: Place, signal: AbortSignal): Promise<void> {
    if (place.own) try { mkdirSync(place.folder, { recursive: true }) } catch { throw new Error(`The folder ${place.folder} cannot be used. Choose another one.`) }
    const total = this.size(), stamp = (at: string) => { const s = statSync(at); return `${s.size}-${s.mtimeMs}` }
    let before = 0
    for (const f of this.model.files) {
      const at = path.join(place.folder, f.name), checking = (n: number) => this.set('installing', place.own ? 'Checking what is already downloaded' : 'Checking your model files', before + n, total)
      if (!existsSync(at) || this.saved.checked[at] !== stamp(at)) {
        if (place.own) {
          await download(this.fetch, { name: 'The model', url: this.model.from + f.name, size: f.size, sha256: f.sha256 }, at, { signal, onCheck: checking, onProgress: (n) => this.set('installing', 'Downloading the model', before + n, total), ...(this.options.pause !== undefined ? { pause: this.options.pause } : {}) })
        } else if ((await hashOf(at, signal, checking)) !== f.sha256) throw new Error(`${f.name} is not the file that was tested with Zorqel, or it is damaged. Let Zorqel download the model instead.`)
        this.write({ checked: { ...this.saved.checked, [at]: stamp(at) } })
      }
      before += f.size
    }
  }

  private async get(release: Release, use: { backend: string; variant: string }, home: string, signal: AbortSignal): Promise<void> {
    const store = path.join(home, 'feed')
    mkdirSync(store, { recursive: true })
    this.set('installing', 'Reading the list of packages')
    const small = async (name: string): Promise<Buffer> => {
      const r = await this.fetch(release.files + name, { signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) }).catch(() => null)
      if (!r?.ok) throw new Error('GitHub could not be reached. Check your internet connection and try again.')
      return Buffer.from(await r.arrayBuffer())
    }
    const list = await small('strata-feed.json'), signature = await small('strata-feed.json.sig'), feed = readFeed(release, list, signature.toString('utf8'))
    writeFileSync(path.join(store, 'strata-feed.json'), list)
    writeFileSync(path.join(store, 'strata-feed.json.sig'), signature)
    const { control, engine } = pickPackages(release, feed, use), total = control.size + engine.size
    let before = 0
    for (const p of [control, engine]) {
      this.set('installing', 'Downloading the engine', before, total)
      await download(this.fetch, { name: 'The engine', url: release.files + p.url, size: p.size, sha256: p.sha256 }, path.join(store, p.url), { signal, onProgress: (n) => this.set('installing', 'Downloading the engine', before + n, total), ...(this.options.pause !== undefined ? { pause: this.options.pause } : {}) })
      before += p.size
    }
    this.set('installing', 'Unpacking the engine')
    const part = path.join(home, 'part'), program = path.join(home, 'program')
    for (const d of [part, program]) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
    mkdirSync(part)
    await new Promise<void>((resolve, reject) => execFile(path.join(system, 'tar.exe'), ['-xf', path.join(store, control.url), '-C', part], { windowsHide: true, timeout: 300_000, signal }, (e) => (e ? reject(new Error('The engine could not be unpacked. The disk may be full.')) : resolve())))
    // The archive may have one folder around everything.
    const inside = readdirSync(part), from = existsSync(path.join(part, 'strata.py')) ? part : path.join(part, inside[0] ?? '')
    if (!existsSync(path.join(from, 'strata.py')) || !existsSync(path.join(from, 'setup.py'))) throw new Error('The engine is not complete.')
    renameSync(from, program)
    rmSync(part, { recursive: true, force: true, maxRetries: 5 })
  }

  /** Strata unpacks its engine and prepares the model. It starts nothing, and it cannot reach the internet by the usual ways. */
  private async prepare(release: Release, files: string, home: string, signal: AbortSignal): Promise<void> {
    this.set('installing', 'Preparing the model')
    const m = this.model, install = path.join(home, 'install'), program = path.join(home, 'program')
    const child = this.spawn(home, ['setup.py', '--yes', '--no-start', '--family', m.family, '--model', m.build, '--gguf-dir', files, '--data-dir', path.join(home, 'data'), '--feed', path.join(home, 'feed'), '--context', String(m.context), '--vision', 'no', '--mtp', 'off', '--host', '127.0.0.1', '--port', '8123', '--no-browser', '--output', 'jsonl'], { STRATA_CONTROL_INSTALL: '1', STRATA_NEED_ENGINE: '1', PYTHONPATH: program })
    let profile = '', problem = ''
    const line = (text: string) => {
      if (!text.startsWith('{')) return
      try {
        const e = JSON.parse(text) as { event?: string; message?: string; run_config?: string }
        if (e.event === 'error') problem = String(e.message ?? '')
        if (e.event === 'done' && typeof e.run_config === 'string') profile = e.run_config
      } catch { /* Not a message for programs. */ }
    }
    const code = await this.wait(child, line, signal)
    signal.throwIfAborted()
    if (code !== 0 || !profile) throw new Error(`Strata could not prepare the model.${problem ? ` It said: ${problem.slice(0, 300)}` : ''}`)
    if (path.dirname(path.resolve(profile)).toLowerCase() !== path.resolve(install).toLowerCase() || !existsSync(profile)) throw new Error('Strata did not write its settings where they belong.')
    writeFileSync(path.join(home, 'ready.json'), JSON.stringify({ version: release.version, profile: path.basename(profile) }))
  }

  private wait(child: ChildProcess, line: (text: string) => void, signal: AbortSignal): Promise<number | null> {
    return new Promise((resolve) => {
      const stop = () => void this.kill(child)
      if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true })
      this.listen(child, line)
      const end = (code: number | null) => { signal.removeEventListener('abort', stop); resolve(code) }
      child.once('error', () => end(null))
      child.once('close', end)
    })
  }

  private listen(child: ChildProcess, line: (text: string) => void): void {
    for (const stream of [child.stdout, child.stderr]) {
      let rest = ''
      stream?.setEncoding('utf8').on('data', (d: string) => {
        const parts = (rest + d).split(/\r?\n/)
        rest = parts.pop()!.slice(-20_000)
        for (const p of parts) if (p.trim()) { this.log.push(this.secret ? p.split(this.secret).join('[key]') : p); if (this.log.length > 200) this.log.shift(); line(p) }
      })
    }
  }

  /** Runs one of Strata's own programs. It gets nothing of the user's environment, and only folders of its own. */
  private spawn(home: string, args: string[], extra: Record<string, string>): ChildProcess {
    const program = path.join(home, 'program'), user = path.join(home, 'home'), at = (p: string) => { const d = path.join(user, p); mkdirSync(d, { recursive: true }); return d }
    const env: Record<string, string> = {}
    for (const k of ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROCESSOR_LEVEL', 'PROCESSOR_REVISION', 'ProgramData', 'ProgramFiles', 'ProgramW6432']) if (process.env[k]) env[k] = process.env[k]!
    const temp = at('Temp')
    for (const d of ['install', 'data']) mkdirSync(path.join(home, d), { recursive: true })
    Object.assign(env, {
      PATH: `${system};${path.dirname(system)}`, USERPROFILE: user, HOMEDRIVE: path.parse(user).root.slice(0, 2), HOMEPATH: user.slice(2), LOCALAPPDATA: at('Local'), APPDATA: at('Roaming'), TEMP: temp, TMP: temp,
      STRATA_INSTALL_DIR: path.join(home, 'install'), STRATA_DATA_DIR: path.join(home, 'data'), STRATA_DOCUMENTS_DIR: at('Documents'), STRATA_COMPONENTS_DIR: path.join(home, 'c'),
      // It never updates itself, never looks for updates, leaves other Stratas alone, and ends when Zorqel is gone.
      STRATA_NO_AUTO_UPDATE: '1', STRATA_UPDATE_CHECK: '0', STRATA_KEEP_LEFTOVERS: '1', STRATA_NO_HANDOVER: '1', STRATA_EXIT_WITH_PARENT: '1',
      // Nothing listens there, so a request to the internet fails at once.
      HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost,::1',
      PYTHONUTF8: '1', PYTHONNOUSERSITE: '1', ...extra
    })
    const python = (this.options.python ?? ((p) => path.join(p, 'python', 'python.exe')))(program)
    return spawn(python, [path.join(program, args[0]!), ...args.slice(1)], { cwd: program, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  }

  // ---- running ----

  start(): Promise<void> {
    if (this.live) return Promise.resolve()
    return (this.loading ??= this.only(async (signal) => {
      if (!this.saved.current) throw new Error('The built-in model is not installed.')
      if (!this.saved.on) this.write({ on: true })
      await this.run(this.saved.current, signal)
    }).finally(() => { this.loading = null }))
  }
  /** For a model call: waits until it is loaded, and loads it when it unloaded itself. */
  async reach(): Promise<{ baseUrl: string; apiKey: string }> {
    await this.unloading
    if (!this.live && (this.loading || this.phase === 'asleep')) await this.start()
    if (!this.live) throw new Error(this.phase === 'failed' ? `The built-in model does not run. ${this.text}` : 'The built-in model is stopped. Start it in Settings, under Local models.')
    return this.live
  }
  /** It is not unloaded until the returned function is called. */
  use(): () => void {
    let over = false
    this.active++
    return () => { if (!over) { over = true; this.active--; this.lastUse = Date.now() } }
  }
  setIdle(minutes: number): void { this.write({ idleMinutes: minutes }); this.lastUse = Date.now(); this.onChange(this.state()) }
  /** Unloads after a while without use. */
  private look(): void {
    if (this.active || this.options.busy?.()) this.lastUse = Date.now()
    const { idleMinutes } = this.saved
    if (!this.live || this.phase !== 'ready' || this.work || this.closed || !idleMinutes || Date.now() - this.lastUse < idleMinutes * (this.options.minuteMs ?? 60_000)) return
    this.unloading = this.only(async () => { this.set('stopping'); await this.end(); this.set(this.rest()) }).catch(() => {}).finally(() => { this.unloading = null })
  }

  /** What the PC has left while the model is loaded. null: it is not loaded, so it takes nothing. */
  async room(): Promise<{ memory: number; graphics: number | null } | null> {
    if (!this.live) return null
    const { used = null, total = null } = (await this.telemetry())?.card ?? {}
    return { memory: freemem(), graphics: used === null || total === null ? null : Math.max(0, total - used) }
  }
  /** At most once a second, no matter how many look. It is no use of the model, so it never loads it or keeps it loaded. */
  async monitor(): Promise<Monitor> {
    const t = await this.telemetry(), { phase } = this
    // It may have ended in between. The engine names only the request it works on, so Zorqel counts the others itself.
    return !t || !this.live ? { ...NOTHING, phase } : { ...t, phase, waiting: t.active === null ? null : Math.max(0, this.active - t.active) }
  }
  private async telemetry(): Promise<ReturnType<typeof readTelemetry> | null> {
    if (!this.live) return null
    const { baseUrl, apiKey } = this.live
    if (!this.seen || this.seen.of !== baseUrl || Date.now() - this.seen.at > 900) this.seen = { at: Date.now(), of: baseUrl, what: this.fetch(`${baseUrl}/telemetry`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(3000), redirect: 'error' }).then(async (r) => (r.ok ? readTelemetry(await r.json()) : null)).catch(() => null) }
    return this.seen.what
  }

  private async run(version: string, signal: AbortSignal): Promise<void> {
    try {
      if (this.saved.model) this.find(this.saved.model.folder)
      await this.begin(version, signal)
      await this.onStarted().catch(() => {})
      signal.throwIfAborted()
      // It may have ended while the context was read.
      if (!this.live) throw new Error('The engine stopped right after its start.')
      this.set('ready')
    } catch (e) {
      await this.end()
      this.set(signal.aborted ? this.rest() : 'failed', signal.aborted ? '' : (e as Error).message)
      throw signal.aborted ? new Error('Stopped.') : e
    }
  }

  /** Starts with the settings that worked last time. When memory runs out, it tries again with less. */
  private async begin(version: string, signal: AbortSignal): Promise<void> {
    for (let level = Math.min(this.saved.levels[version] ?? 0, LEVELS.length - 1); ; level++) {
      this.set('starting', level ? 'Loading the model with lower settings' : 'Loading the model')
      const failed = await this.launch(version, LEVELS[level]!, signal)
      signal.throwIfAborted()
      if (!failed) { if ((this.saved.levels[version] ?? 0) !== level) this.write({ levels: { ...this.saved.levels, [version]: level } }); return }
      if (!failed.memory) throw new Error(failed.text)
      if (level === LEVELS.length - 1) throw new Error('There is not enough memory for the model, also with the lowest settings. Close other programs and try again.')
    }
  }

  private async launch(version: string, lower: Record<string, number>, signal: AbortSignal): Promise<{ memory: boolean; text: string } | null> {
    await this.end()
    const home = this.folder(version), file = path.join(home, 'install', 'zorqel.json')
    writeFileSync(file, JSON.stringify(profile(JSON.parse(readFileSync(path.join(home, 'install', path.basename(JSON.parse(readFileSync(path.join(home, 'ready.json'), 'utf8')).profile)), 'utf8')), lower)))
    const port = await freePort(), key = randomBytes(32).toString('base64url'), address = { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: key }
    this.log = []
    this.secret = key
    let ready = false, over = false
    const child = this.spawn(home, ['strata.py', 'serve', '--profile', file, '--host', '127.0.0.1', '--port', String(port), '--offline'], { STRATA_API_KEY: key })
    this.child = child
    this.listen(child, (text) => { if (/^\s*ready: http/.test(text)) ready = true })
    const gone = new Promise<void>((resolve) => { const end = () => { over = true; if (this.child === child) this.lost(); resolve() }; child.once('error', end); child.once('close', end) })
    const until = Date.now() + (this.options.startMs ?? 600_000)
    while (!ready && !over && !signal.aborted && Date.now() < until) await Promise.race([gone, new Promise((r) => setTimeout(r, 100))])
    if (signal.aborted) return null
    if (over) { const text = this.log.join('\n'); return { memory: NO_MEMORY.test(text), text: `The engine stopped while it was starting.${last(this.log)}` } }
    if (!ready) return { memory: false, text: 'The engine did not start in time.' }
    // It must want the key. Otherwise every program on this PC could use it.
    const ask = async (auth: boolean) => (await this.fetch(`${address.baseUrl}/models`, { headers: auth ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(15_000), redirect: 'error' }).catch(() => null))?.status
    const [open, own] = [await ask(false), await ask(true)]
    if (open !== 401 || own !== 200) return { memory: false, text: 'The engine started, but did not answer as it should.' }
    if (over) return { memory: false, text: 'The engine stopped right after its start.' }
    this.live = address
    return null
  }

  /** The program ended without being asked to. */
  private lost(): void {
    this.child = null
    const was = this.live
    this.live = null
    if (was && this.phase === 'ready') this.set('failed', NO_MEMORY.test(this.log.join('\n')) ? 'The engine ran out of memory and stopped. Close other programs and start it again.' : 'The engine stopped unexpectedly. Start it again.')
  }

  /** Stops the model, or pauses the installation. A model that the user stopped does not load by itself again. */
  async stop(): Promise<void> {
    const paused = !!this.work && this.installing
    await this.halt()
    if (paused || !this.saved.current) return
    this.write({ on: false })
    this.set('stopped')
  }
  private async halt(): Promise<void> {
    if (this.work) {
      this.work.abort()
      while (this.work) await new Promise((r) => setTimeout(r, 20))
      return
    }
    if (!this.child) return
    this.set('stopping')
    await this.end()
    this.set(this.rest())
  }
  async restart(): Promise<void> { await this.halt(); await this.start() }

  /** Ends only the program that Zorqel started, with everything it started. It has nothing to save. */
  private async end(): Promise<void> {
    const { child } = this
    this.child = null
    this.live = null
    if (child) await this.kill(child)
  }
  private async kill(child: ChildProcess): Promise<void> {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    const closed = new Promise<void>((r) => child.once('close', () => r()))
    await new Promise<void>((r) => execFile(path.join(system, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, () => r()))
    await Promise.race([closed, new Promise((r) => setTimeout(r, 10_000))])
  }

  /** Uses the version before again. The other one stays, so this works in both directions. */
  back(): Promise<void> {
    return this.only(async (signal) => {
      const { current, previous } = this.saved
      if (!current || !this.installed(previous)) throw new Error('There is no earlier version to go back to.')
      const wasReady = !!this.live
      await this.end()
      this.write({ current: previous, previous: current })
      this.set(this.rest())
      if (wasReady) await this.run(previous, signal)
    })
  }

  /** Deletes the engine with its logs and prepared data. `files`: also the model, but only when Zorqel downloaded it. */
  remove({ files }: { files: boolean }): Promise<void> {
    return this.only(async () => {
      await this.end()
      for (const r of this.releases) rmSync(this.folder(r.version), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
      const { model, idleMinutes, checked } = this.saved
      if (files && model?.own) {
        for (const f of this.model.files) for (const end of ['', '.part']) rmSync(path.join(model.folder, f.name + end), { force: true, maxRetries: 10, retryDelay: 200 })
        // Only when nothing else is in it.
        try { rmdirSync(model.folder) } catch { /* It stays. */ }
      }
      this.saved = { current: null, previous: null, levels: {}, model: null, pending: false, on: true, idleMinutes, checked: files ? {} : checked }
      if (existsSync(this.root)) this.write({})
      await this.onRemoved()
      this.set('none')
    })
  }

  async dispose(): Promise<void> { this.closed = true; clearInterval(this.timer); await this.halt() }
}

/** Strata's own settings for this model, with Zorqel's rules on top. No key is written here. */
export function profile(own: Record<string, unknown>, lower: Record<string, number>): Record<string, unknown> {
  const { api_key: _key, ...rest } = own, args = Array.isArray(own.args) ? own.args.map(String) : []
  for (const [name, value] of Object.entries(lower)) { const i = args.indexOf(name); if (i >= 0) args[i + 1] = String(value); else args.push(name, String(value)) }
  // No conversation on the disk, no repairs that nobody sees, and no browser window.
  return { ...rest, args, host: '127.0.0.1', open_browser: false, conversation_spill_persist: false, tool_call_recovery: false, tool_markup_retry: false }
}

const last = (log: string[]): string => { const line = log.findLast((l) => /error|failed|\[X\]/i.test(l)); return line ? ` It said: ${line.trim().slice(0, 300)}` : '' }
const freePort = (): Promise<number> => new Promise((resolve, reject) => { const s = createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)) }) })
