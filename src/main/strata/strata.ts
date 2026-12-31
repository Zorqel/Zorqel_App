import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { freemem } from 'node:os'
import path from 'node:path'
import { checkLoad, RECOMMENDED, sameLoad, type LoadSettings, type Measured } from '../../shared/load'
import type { Monitor, StrataOffer, StrataPhase, StrataState } from '../../shared/types'
import type { FetchLike } from '../providers/common'
import { download, hashOf } from './download'
import { amount, cardWorks, freeSpace, judge, readHardware, type Card, type Hardware, type Verdict } from './hardware'
import { less, LEVELS, profile, type Parts, type Profile } from './load'
import { NOTHING, readTelemetry } from './monitor'
import { pickPackages, readFeed, RELEASES, type Release } from './release'
import { speedSteps, type SpeedStep } from './speed'

export { profile } from './load'

export interface ModelOffer {
  name: string; by: string; licence: string; page: string; from: string; family: string; build: string; context: number
  files: { name: string; size: number; sha256: string }[]
  /** The part that reads pictures. */
  pictures?: { name: string; url: string; size: number; sha256: string }
  /** A draft layer is inside the first file, and so many tokens ahead are the best on the tested card. */
  drafts?: number
  /** Bytes that one token of a conversation takes, for each way to keep it. */
  perToken?: Record<string, number>
}
/** The one model of the first version. The addresses name a fixed revision, and the checksums are Hugging Face's own for it. */
export const MODEL: ModelOffer = {
  name: 'Qwen4 35B A3B', by: 'Qwen, made smaller by Unsloth', licence: 'Apache 2.0', page: 'https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF',
  from: 'https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/3260a77d6f04ad2a5b227b1915b6a1d148140fad/UD-IQ4_XS/',
  family: 'qwen4-35b-a3b', build: 'UD-IQ4_XS', context: 131_072,
  files: [
    { name: 'Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf', size: 20_516_282_464, sha256: '9ac1d6d207656af457571f7acd06896f0af1a71c40cd14ea1c99d2c1d2bd1832' },
    { name: 'Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf', size: 11_520_258_240, sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' }
  ],
  pictures: { name: 'mmproj-BF16.gguf', url: 'https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/3260a77d6f04ad2a5b227b1915b6a1d148140fad/mmproj-BF16.gguf', size: 902_822_144, sha256: 'db3ccef727493272bd338ca87a3e186caaf5fe442118de1c561f7e07ac15a70e' },
  drafts: 3,
  perToken: { fp16: 20_480, int8: 10_560, k8v4: 8160, q4_0: 5760 }
}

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
  settings: LoadSettings
  /** The last ones it loaded with. */
  worked: LoadSettings | null
  speeds: Measured[]
}

const NO_MEMORY = /out of memory|OutOfMemory|bad_alloc|not enough (free )?(vram|ram|memory)|cannot allocate|memory allocation failed|paging file/i
/** Windows allows 259 letters in a path, and the longest one inside of the engine's folder has 198. */
const LONGEST = 60
/** Packages, unpacked engine and prepared data, with some room. */
const ENGINE_NEEDS = 4 * 1024 ** 3
const OWN_FOLDER = 'Zorqel models'
const stampOf = (file: string): string => { const s = statSync(file); return `${s.size}-${s.mtimeMs}` }
const BUSY = 'The built-in model is busy. Wait until this step is done, or stop it.'
const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')

export interface StrataOptions {
  releases?: Release[]; model?: ModelOffer; hardware?: () => Promise<Hardware>
  /** The program that runs Strata's files. It brings its own Python. */
  python?: (program: string) => string
  /** Asks the engine's own program which graphics cards it can use. */
  look?: (file: string) => Promise<string>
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
  /** One answer for the speed test. Goes through the gateway too. */
  speak: (step: SpeedStep, signal: AbortSignal) => Promise<void> = async () => {}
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
  /** What runs with less than was chosen. */
  private missed: string[] = []
  private seeing = false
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
      lowered: !!current && !!levels[current], less: this.missed, folder: model?.folder ?? null, own: !!model?.own, idleMinutes,
      settings: this.saved.settings, worked: this.saved.worked, speeds: this.saved.speeds,
      can: { drafting: this.model.drafts ?? 0, pictures: this.model.pictures ? { size: this.pictureFile() ? 0 : this.model.pictures.size } : null, context: this.model.context, perToken: this.model.perToken ?? null }
    }
  }
  /** It was loaded with the part for pictures. */
  sees(): boolean { return this.seeing }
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
    return { current: this.installed(s.current) ? s.current : null, previous: this.installed(s.previous) ? s.previous : null, levels: s.levels ?? {}, model: s.model ?? null, pending: !!s.pending, on: s.on ?? true, idleMinutes: s.idleMinutes ?? 15, checked: s.checked ?? {}, settings: known(s.settings) ?? RECOMMENDED, worked: known(s.worked), speeds: (Array.isArray(s.speeds) ? s.speeds : []).flatMap((x) => { const settings = known(x.settings); return settings ? [{ ...x, settings }] : [] }) }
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
  /** Bytes for the part for pictures that are still to be downloaded. */
  private morePictures(folder: string): number { const p = this.model.pictures; return p && this.saved.settings.pictures !== 'off' && !this.pictureFile(folder) ? p.size : 0 }
  /** Why it does not fit there, or null. The model may go to another drive than the engine. */
  private async problem(place: Place, onEngineDrive: number): Promise<string | null> {
    if (path.join(this.folder(this.releases[0]!.version), 'c').length > LONGEST) return `Zorqel's folder ${this.root} has a name that is too long for the engine. Windows allows only a certain length.`
    const drive = (p: string) => path.parse(path.resolve(p)).root, model = (place.own ? this.missing(place.folder) : 0) + (place.own ? this.morePictures(place.folder) : 0), engine = this.installed(this.releases[0]!.version) ? 0 : ENGINE_NEEDS
    const same = drive(place.folder).toLowerCase() === drive(this.root).toLowerCase(), needs = [{ at: this.root, bytes: engine + (same ? model : 0) + (place.own ? 0 : this.morePictures(place.folder)), free: onEngineDrive }]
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
    const pc = await this.pc(), { level, tested, reason, note, use } = judge(pc, this.size()), release = this.releases[0]!, { name, by, licence, page } = this.model
    const at = folder ?? (this.saved.model?.own ? this.saved.model.folder : this.options.models ?? path.join(this.root, 'models'))
    return {
      level, tested, reason, note, problem: await this.problem({ folder: at, own: !reuse }, pc.free), folder: at, home: this.root, needs: ENGINE_NEEDS,
      model: { name, by, licence, page, size: reuse ? 0 : this.missing(at) },
      pictures: this.model.pictures ? { name: 'The part for pictures', by, licence, page, size: this.morePictures(at) } : null,
      engine: { name: `Strata ${release.version}`, by: 'the Strata project', licence: use?.backend === 'cuda' ? 'MIT, and its parts by NVIDIA have their own licence' : 'MIT, and its parts by AMD have MIT and similar licences', page: 'https://github.com/Niko1221/Strata', size: (use && release.sizes[use.variant || use.backend]) ?? null }
    }
  }

  /** Runs one thing at a time. A second one is refused and not put in a queue. */
  private async only<T>(run: (signal: AbortSignal) => Promise<T>, installing = false): Promise<T> {
    if (this.closed) throw new Error('Zorqel is closing.')
    if (this.work) throw new Error(BUSY)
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
        // Files that are already there cost no download, so they come first.
        if (!place.own) await this.files(place, signal)
        // Otherwise the engine: it is much smaller, and it can say whether the driver works before the model is downloaded.
        const engine = await this.get(release, verdict.use, home, signal)
        if (verdict.use.backend === 'hip') await this.tryCard(engine, home, verdict.card!, signal)
        if (place.own) await this.files(place, signal)
        await this.defaultPictures(signal)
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

  private async get(release: Release, use: { backend: string; variant: string }, home: string, signal: AbortSignal): Promise<string> {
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
    return path.join(store, engine.url)
  }

  /** Strata names no oldest driver for AMD cards, so its own program is asked. An unclear answer stops nobody: the first start shows it then. */
  private async tryCard(engine: string, home: string, card: Card, signal: AbortSignal): Promise<void> {
    const mark = path.join(home, 'card.txt'), asked = `${card.name} ${card.driver}`, folder = path.join(home, 'look')
    if (existsSync(mark) && readFileSync(mark, 'utf8') === asked) return
    this.set('installing', 'Checking whether the engine can use the graphics card')
    const run = (file: string, args: string[], options: object = {}) => new Promise<string>((resolve, reject) => execFile(file, args, { windowsHide: true, timeout: 120_000, encoding: 'utf8', signal, ...options }, (e, out) => (e ? reject(e) : resolve(String(out)))))
    let text = ''
    try {
      if (this.options.look) text = await this.options.look(engine)
      else {
        rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
        mkdirSync(folder, { recursive: true })
        await run(path.join(system, 'tar.exe'), ['-xf', engine, '-C', folder], { timeout: 300_000 })
        // The package may have one folder around everything.
        const at = [folder, ...readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(folder, e.name))].find((d) => existsSync(path.join(d, 'strata-device.exe')))
        if (at) text = await run(path.join(at, 'strata-device.exe'), ['--list-devices'], { cwd: at, env: this.env(home, { PATH: `${at};${path.join(at, 'rocm', 'bin')};${system};${path.dirname(system)}` }) })
      }
    } catch { /* Not a clear answer. */ } finally { try { rmSync(folder, { recursive: true, force: true, maxRetries: 5 }) } catch { /* Removed with the engine. */ } }
    signal.throwIfAborted()
    const works = cardWorks(text)
    if (works === false) throw new Error(`The engine cannot use ${card.name} with the installed driver (${card.driver || 'unknown'}). Get the newest driver from AMD, restart the PC and try again.`)
    if (works) writeFileSync(mark, asked)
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

  /** For Strata's own programs: nothing of the user's environment, and only folders of its own. */
  private env(home: string, extra: Record<string, string>): Record<string, string> {
    const user = path.join(home, 'home'), at = (p: string) => { const d = path.join(user, p); mkdirSync(d, { recursive: true }); return d }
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
    return env
  }
  private spawn(home: string, args: string[], extra: Record<string, string>): ChildProcess {
    const program = path.join(home, 'program'), env = this.env(home, extra)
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
    if (!this.live) throw new Error(this.phase === 'failed' ? `The built-in model does not run. ${this.text}` : 'The built-in model is stopped. Start it in Settings, under Models.')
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

  private async run(version: string, signal: AbortSignal, exactly = false): Promise<void> {
    try {
      if (this.saved.model) this.find(this.saved.model.folder)
      await this.begin(version, signal, exactly)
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

  /**
   * Starts with the user's settings, and with what worked last time. When memory runs out, it tries again with less.
   * exactly: the user just chose them, so they are not changed. It fails instead.
   */
  private async begin(version: string, signal: AbortSignal, exactly = false): Promise<void> {
    const home = this.folder(version), { settings } = this.saved
    const own = JSON.parse(readFileSync(path.join(home, 'install', path.basename(JSON.parse(readFileSync(path.join(home, 'ready.json'), 'utf8')).profile)), 'utf8')) as Record<string, unknown>
    const args = Array.isArray(own.args) ? own.args.map(String) : [], { parts, notes } = await this.parts(home, args[args.indexOf('--native') + 1] ?? '', signal)
    const at = (level: number) => profile(own, LEVELS[level]!.args, settings, parts, LEVELS[level]!.plain)
    let before = ''
    for (let level = exactly ? 0 : Math.min(this.saved.levels[version] ?? 0, LEVELS.length - 1); ; level++) {
      const use = at(level), text = JSON.stringify(use)
      // A step that changes nothing for these settings is left out.
      if (text !== before) {
        this.set('starting', level ? 'Loading the model with lower settings' : 'Loading the model')
        const failed = await this.launch(home, use, signal)
        signal.throwIfAborted()
        if (!failed) {
          this.missed = [...notes, ...less(at(0), use)]
          this.seeing = !!use.vision
          this.write({ levels: { ...this.saved.levels, [version]: level }, ...(level ? {} : { worked: settings }) })
          return
        }
        if (!failed.memory) throw new Error(failed.text)
        if (exactly) throw new Error('These settings need more memory than is free now. Choose a smaller context or fewer extras, or close other programs.')
      }
      before = text
      if (level === LEVELS.length - 1) throw new Error('There is not enough memory for the model, also with the lowest settings. Close other programs and try again.')
    }
  }

  // ---- parts that some settings need ----

  private pictureFile(folder = this.saved.model?.folder): string | null {
    const p = this.model.pictures
    if (!p) return null
    // Next to the model, or one folder above it, as on Hugging Face.
    return [folder, folder && path.dirname(folder), path.join(this.root, 'pictures')].flatMap((d) => (d ? [path.join(d, p.name)] : [])).find((f) => { try { return statSync(f).size === p.size } catch { return false } }) ?? null
  }
  /** The part for pictures that is already there, but only with the right checksum. */
  private async rightPictures(signal: AbortSignal): Promise<string | null> {
    const file = this.pictureFile(), p = this.model.pictures
    if (!file || !p) return null
    if (this.saved.checked[file] === stampOf(file)) return file
    if ((await hashOf(file, signal, (n) => this.set(this.installing ? 'installing' : 'starting', 'Checking the part for pictures', n, p.size))) !== p.sha256) return null
    this.write({ checked: { ...this.saved.checked, [file]: stampOf(file) } })
    return file
  }
  /** Finds the part for pictures, or downloads it. A file of the user is only read. */
  private async getPictures(signal: AbortSignal): Promise<void> {
    const p = this.model.pictures
    if (!p) throw new Error('This model cannot see pictures.')
    if (await this.rightPictures(signal)) return
    const found = this.pictureFile(), place = this.saved.model, folder = place?.own ? place.folder : path.join(this.root, 'pictures'), to = path.join(folder, p.name)
    if (found && found !== to) throw new Error(`${p.name} in ${path.dirname(found)} is not the file that was tested with Zorqel, or it is damaged. Move it away, and Zorqel downloads the right one.`)
    mkdirSync(folder, { recursive: true })
    const have = existsSync(`${to}.part`) ? statSync(`${to}.part`).size : 0, free = await (this.options.free ?? freeSpace)(folder)
    if (free < p.size - have) throw new Error(`There is not enough space on drive ${path.parse(folder).root} ${amount(p.size - have)} are needed, and ${amount(free)} are free.`)
    await download(this.fetch, { name: 'The part for pictures', url: p.url, size: p.size, sha256: p.sha256 }, to, { signal, onProgress: (n) => this.set('installing', 'Downloading the part for pictures', n, p.size), ...(this.options.pause !== undefined ? { pause: this.options.pause } : {}) })
    this.write({ checked: { ...this.saved.checked, [to]: stampOf(to) } })
  }
  /** Pictures are on by default, but only somebody who chose them has to wait for them. Without their part the model still works. */
  private async defaultPictures(signal: AbortSignal): Promise<void> {
    if (!this.model.pictures || this.saved.settings.pictures !== null) return
    await this.getPictures(signal).catch(() => {})
    signal.throwIfAborted()
  }
  /** Strata's own tool copies the draft layer out of the model file. That takes seconds, and nothing is downloaded. */
  private async getDraft(home: string, model: string, signal: AbortSignal): Promise<string | null> {
    const folder = path.join(home, 'data', 'draft'), part = `${folder}.new`, program = path.join(home, 'program'), words = this.saved.settings.draftWords ?? 'cjk'
    const all = ['dense.bin', 'experts.bin'], list = path.join(program, 'data', words === 'cjk' ? 'draft_vocab.bin' : `draft_vocab_${words}.bin`)
    if (!existsSync(list)) return null
    if (!all.every((f) => existsSync(path.join(folder, f)))) {
      this.set('starting', 'Preparing the part for drafting')
      rmSync(part, { recursive: true, force: true, maxRetries: 5 })
      const code = await this.wait(this.spawn(home, [path.join('tools', 'qwen4_mtp_rt.py'), '--gguf', model, '--out', part, '--experts', 'native'], {}), () => {}, signal)
      signal.throwIfAborted()
      if (code !== 0 || !all.every((f) => existsSync(path.join(part, f)))) { rmSync(part, { recursive: true, force: true, maxRetries: 5 }); return null }
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
      renameSync(part, folder)
    }
    copyFileSync(list, path.join(folder, 'draft_vocab.bin'))
    return folder
  }
  /** Without an extra part the model still runs, and the page says what is missing. */
  private async parts(home: string, model: string, signal: AbortSignal): Promise<{ parts: Parts; notes: string[] }> {
    const { settings } = this.saved, notes: string[] = [], ahead = this.model.drafts ?? 0, parts: Parts = { draft: null, pictures: null }
    await this.end()
    if (ahead && settings.drafting !== 0) {
      const folder = await this.getDraft(home, model, signal)
      if (folder) parts.draft = { folder, ahead }; else notes.push('no drafting, because its part could not be made')
    }
    if (this.model.pictures && settings.pictures !== 'off') {
      const file = await this.rightPictures(signal)
      if (file) parts.pictures = { file }; else notes.push('no pictures, because their part is missing. Choose "Read by the graphics card" and save, and Zorqel downloads it')
    }
    return { parts, notes }
  }

  /** Saves the settings and loads the model with them. When the model is stopped, it stays so. */
  configure(raw: unknown): Promise<void> {
    const settings = checkLoad(raw)
    if (this.work) throw new Error(BUSY)
    // A message that comes now waits until the model is loaded again.
    return (this.loading = this.only(async (signal) => {
      const { current, on } = this.saved
      if (!current) throw new Error('The built-in model is not installed.')
      if (settings.pictures !== 'off' && (settings.pictures || this.model.pictures)) try { await this.getPictures(signal) } catch (e) {
        // Nobody asked for them, so the other settings are used without them.
        if (settings.pictures || signal.aborted) {
          // The model goes on as before.
          this.set(this.live ? 'ready' : this.rest(), `${signal.aborted ? 'Stopped.' : (e as Error).message} The settings did not change.`)
          throw signal.aborted ? new Error('Stopped.') : e
        }
      }
      this.installing = false
      // Before the settings are saved, so the page never shows them as loaded while the old engine still ends.
      if (on) this.set('starting', 'Loading the model')
      this.write({ settings, levels: { ...this.saved.levels, [current]: 0 } })
      this.missed = []
      if (!on) { this.set('stopped'); return }
      await this.run(current, signal, !sameLoad(settings, RECOMMENDED))
    }, true).finally(() => { this.loading = null }))
  }

  /** Measures how fast it reads and writes with the settings it runs with. Takes about half a minute. */
  measure(): Promise<void> {
    return this.only(async (signal) => {
      const { live } = this
      if (!live || this.phase !== 'ready') throw new Error('Load the model first.')
      if (this.active || this.options.busy?.()) throw new Error('The model is working now. Try again when it is done.')
      const finished = async () => { const t = (await (await this.fetch(`${live.baseUrl}/telemetry`, { headers: { authorization: `Bearer ${live.apiKey}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), redirect: 'error' })).json()) as any; return { id: t?.recent?.[0]?.id, last: readTelemetry(t).last } }
      const steps = speedSteps(), found: Record<SpeedStep['kind'], number[]> = { reading: [], code: [], text: [] }
      try {
        for (const [i, s] of steps.entries()) {
          this.set('ready', `Testing the speed, step ${i + 1} of ${steps.length}`)
          const before = (await finished()).id
          await this.speak(s, signal)
          let now = await finished()
          for (let n = 0; n < 20 && now.id === before; n++) { await new Promise((r) => setTimeout(r, 100)); now = await finished() }
          const value = now.id === before ? null : s.kind === 'reading' ? now.last?.reading : now.last?.writing
          if (!value) throw new Error('The engine does not say how fast it was.')
          found[s.kind].push(value)
        }
        const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
        this.write({ speeds: [{ at: Date.now(), settings: this.saved.settings, lowered: this.state().lowered, reading: mean(found.reading), code: mean(found.code), text: mean(found.text) }, ...this.saved.speeds].slice(0, 8) })
        this.set('ready')
      } catch (e) {
        if (this.live) this.set('ready', signal.aborted ? '' : `The speed could not be measured. ${(e as Error).message}`)
        throw signal.aborted ? new Error('Stopped.') : e
      }
    })
  }

  private async launch(home: string, use: Profile, signal: AbortSignal): Promise<{ memory: boolean; text: string } | null> {
    await this.end()
    const file = path.join(home, 'install', 'zorqel.json')
    writeFileSync(file, JSON.stringify(use))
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
    await this.halt(paused)
    if (paused || !this.saved.current) return
    this.write({ on: false })
    this.set('stopped')
  }
  /** keep: only the download stops, and a model that runs goes on. */
  private async halt(keep = false): Promise<void> {
    if (this.work) {
      this.work.abort()
      while (this.work) await new Promise((r) => setTimeout(r, 20))
      if (keep) return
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
      const { model, idleMinutes, checked } = this.saved, { pictures } = this.model
      if (files) rmSync(path.join(this.root, 'pictures'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
      if (files && model?.own) {
        for (const f of [...this.model.files, ...(pictures ? [pictures] : [])]) for (const end of ['', '.part']) rmSync(path.join(model.folder, f.name + end), { force: true, maxRetries: 10, retryDelay: 200 })
        // Only when nothing else is in it.
        try { rmdirSync(model.folder) } catch { /* It stays. */ }
      }
      this.saved = { current: null, previous: null, levels: {}, model: null, pending: false, on: true, idleMinutes, checked: files ? {} : checked, settings: RECOMMENDED, worked: null, speeds: [] }
      this.missed = []
      if (existsSync(this.root)) this.write({})
      await this.onRemoved()
      this.set('none')
    })
  }

  async dispose(): Promise<void> { this.closed = true; clearInterval(this.timer); await this.halt() }
}

/** Settings from the file, or null when they are damaged. */
const known = (raw: unknown): LoadSettings | null => { try { return raw ? checkLoad(raw) : null } catch { return null } }

const last = (log: string[]): string => { const line = log.findLast((l) => /error|failed|\[X\]/i.test(l)); return line ? ` It said: ${line.trim().slice(0, 300)}` : '' }
const freePort = (): Promise<number> => new Promise((resolve, reject) => { const s = createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)) }) })
