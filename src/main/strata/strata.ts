import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, createReadStream, createWriteStream, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { freemem } from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { checkLoad, RECOMMENDED, sameLoad, type LoadKey, type LoadSettings, type Measured } from '../../shared/load'
import type { Monitor, StrataChoice, StrataOffer, StrataPhase, StrataState } from '../../shared/types'
import type { FetchLike } from '../providers/common'
import { FIRST, MODELS, type FileOffer, type ModelOffer } from './catalog'
import { download, hashOf } from './download'
import { amount, cardWorks, freeSpace, judge, readHardware, recommend, roomy, type Card, type Hardware, type Verdict } from './hardware'
import { less, levelsOf, profile, type Parts, type Profile } from './load'
import { NOTHING, readTelemetry } from './monitor'
import { controlOf, engineVersion, pickPackages, placeOf, readFeed, RELEASES, type Release } from './release'
import { speedSteps, type SpeedStep } from './speed'

export { profile } from './load'

/** Where the model's files are. */
interface Place { folder: string; /** Zorqel downloaded them. Others are only read, and never deleted. */ own: boolean }
/** What belongs to one model. */
interface One {
  place: Place | null; levels: Record<string, number>
  /** The name it has in the engine, and so in Zorqel's list of models. */
  modelId: string | null
  settings: LoadSettings
  /** The last ones it loaded with. */
  worked: LoadSettings | null
  speeds: Measured[]
  /** The kind of graphics card its engine is for. */
  backend?: string | null
}
interface Saved {
  current: string | null; previous: string | null
  /** The one that is used. */
  chosen: string | null
  /** Its installation began and is not done. */
  pending: string | null
  models: Record<string, One>
  /** Loads by itself when it is needed. The user's own Stop ends that. */
  on: boolean
  idleMinutes: number
  /** Files with the right checksum, by size and time, so 30 GB are not read again each time. */
  checked: Record<string, string>
  /** Model files that the user added. */
  own: ModelOffer[]
}
const FRESH: One = { place: null, levels: {}, modelId: null, settings: RECOMMENDED, worked: null, speeds: [] }

const NO_MEMORY = /out of memory|OutOfMemory|bad_alloc|not enough (free )?(vram|ram|memory)|cannot allocate|memory allocation failed|paging file/i
/** Windows allows 259 letters in a path, and the longest one inside of the engine's folder has 198. */
const LONGEST = 60
/** For what Strata prepares and for its logs. */
const PREPARED = 1024 ** 3
const OWN_FOLDER = 'Zorqel models'
const stampOf = (file: string): string => { const s = statSync(file); return `${s.size}-${s.mtimeMs}` }
/** What Strata says about files of the user. use: the model and the role of each file, when it is clear. */
const SCAN = z.object({
  ok: z.boolean(), choices: z.array(z.string()).default([]),
  use: z.object({ family: z.string(), model: z.string(), gguf_dir: z.string(), files: z.record(z.string(), z.string()).refine((f) => Object.keys(f).length > 0) }).nullish()
})
const PLAN = z.object({
  ok: z.boolean(), error: z.union([z.string(), z.object({ message: z.string().optional() })]).optional(),
  plan: z.object({ model_dir: z.string(), plain_issues: z.array(z.string()).default([]), files: z.array(z.object({ name: z.string(), bytes: z.number().int().positive() })), candidate_selection: z.object({ family: z.string(), model: z.string(), custom: z.boolean().default(true) }).nullable() }).optional()
})
const BUSY = 'The built-in model is busy. Wait until this step is done, or stop it.'
const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')

export interface StrataOptions {
  releases?: Release[]; models?: ModelOffer[]
  hardware?: () => Promise<Hardware>
  /** The program that runs Strata's files. It brings its own Python. */
  python?: (program: string) => string
  /** Asks the engine's own program which graphics cards it can use. */
  look?: (file: string) => Promise<string>
  /** How long a start may take. */
  startMs?: number; pause?: number
  /** Where models go when the user chooses nothing. */
  folder?: string
  /** The file with the folders of all models. It is with the settings, so it outlives the engine. */
  places?: string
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
  /** modelId: the name of a deleted model in the list. Without it nothing is left. */
  onRemoved: (modelId?: string | null) => Promise<void> = async () => {}
  /** Another model is in use now. */
  onSwitched: () => Promise<void> = async () => {}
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
  private known: ModelOffer[]
  private catalog: ModelOffer[]
  /** The one that is being installed. Until that is done, another one can stay in use. */
  private next: ModelOffer | null = null
  /** What the engine that runs now, or ran last, was started with. */
  private running: string | null = null

  constructor(private root: string, private fetch: FetchLike, private options: StrataOptions = {}) {
    this.releases = options.releases ?? RELEASES
    this.catalog = this.known = [...(options.models ?? MODELS), ...this.readOwn()]
    this.catalog = this.catalog.filter((m) => !m.own)
    this.saved = this.read()
    this.places = this.readPlaces()
    this.phase = this.rest()
    this.timer = setInterval(() => this.look(), Math.min(15_000, options.minuteMs ?? 15_000))
    this.timer.unref()
  }

  /** The model that things are about: the one being installed, or the one in use. */
  private get model(): ModelOffer { return this.next ?? this.byId(this.saved.chosen ?? this.saved.pending) ?? this.first }
  /** The one to begin with, which was the only one at first. */
  private get first(): ModelOffer { return this.byId(FIRST.id) ?? this.known[0]! }
  private byId(id: string | null | undefined): ModelOffer | undefined { return this.known.find((m) => m.id === id) }
  private get one(): One { return this.saved.models[this.model.id] ?? FRESH }
  private note(part: Partial<One>, id = this.model.id): void { if (part.place) this.remember(id, part.place); this.write({ models: { ...this.saved.models, [id]: { ...(this.saved.models[id] ?? FRESH), ...part } } }) }
  /** The name in the list of models of the one in use. */
  modelId(): string | null { return this.saved.models[this.running ?? this.saved.chosen ?? '']?.modelId ?? null }
  /** Where the model answers now. The key is new for each start, and only in memory. */
  address(): { baseUrl: string; apiKey: string } | null { return this.live }
  state(): StrataState {
    const { current, previous, idleMinutes, chosen } = this.saved, { place, levels, settings, worked, speeds, backend } = this.one, m = this.model
    const newest = this.releases[0]!.version, ms = Date.now() - this.pace.at, got = this.done - this.pace.done
    return {
      engines: Object.fromEntries(this.releases.map((r) => [r.version, engineVersion(r, m.engine, backend)])),
      phase: this.phase, id: m.id, name: m.name, build: m.label, chosen, version: this.next && !this.has(this.next) ? null : chosen && current,
      previous: this.has(this.byId(chosen), previous) ? previous : null, newer: current && current !== newest && previous !== newest ? newest : null, pending: this.saved.pending, text: this.text, done: this.done, total: this.total,
      left: this.total && ms > 3000 && got > 0 ? Math.round(((this.total - this.done) * ms) / got / 1000) : null,
      lowered: !!current && !!levels[current], less: this.missed, folder: place?.folder ?? null, own: !!place?.own, idleMinutes, installed: this.known.filter((x) => this.has(x)).map((x) => x.id),
      settings, worked, speeds,
      can: { drafting: m.drafts ?? 0, pictures: m.pictures ? { size: this.pictureFile() ? 0 : m.pictures.size } : null, context: m.context, perToken: m.perToken ?? null, fields: m.fields, engine: m.engine }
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
  private listed(version: string | null | undefined): version is string { return !!version && this.releases.some((r) => r.version === version) }
  /** Strata prepared this model with this version of the engine. */
  private readyFile(m: ModelOffer, version: string): string { return path.join(this.folder(version), 'ready', `${m.id.replace(/[^\w.-]+/g, '_')}.json`) }
  private has(m: ModelOffer | undefined, version = this.saved.current): boolean { return !!m && this.listed(version) && existsSync(this.readyFile(m, version)) }
  private installed(version: string | null | undefined): version is string { return this.listed(version) && this.known.some((m) => this.has(m, version)) }
  private read(): Saved {
    let s: any = {}
    try { s = JSON.parse(readFileSync(path.join(this.root, 'state.json'), 'utf8')) } catch { /* Nothing is installed. */ }
    // Before there were several models, everything was about the first one.
    if (s && !s.models && (s.current || s.pending || s.model)) {
      for (const { version } of this.releases) {
        const old = path.join(this.folder(version), 'ready.json'), now = this.readyFile(FIRST, version)
        if (existsSync(old)) try { mkdirSync(path.dirname(now), { recursive: true }); renameSync(old, now); writeFileSync(path.join(this.folder(version), 'engines.json'), JSON.stringify(['q4_lite'])) } catch { /* It is installed again then. */ }
      }
      s = { ...s, chosen: s.current ? FIRST.id : null, pending: s.pending ? FIRST.id : null, models: { [FIRST.id]: { place: s.model ?? null, levels: {}, modelId: null, settings: s.settings, worked: s.worked, speeds: s.speeds } } }
    }
    const models = Object.fromEntries(this.known.flatMap((m) => {
      const o = s?.models?.[m.id]
      return o ? [[m.id, { place: o.place ?? null, levels: o.levels ?? {}, modelId: o.modelId ?? null, settings: known(o.settings) ?? RECOMMENDED, worked: known(o.worked), backend: typeof o.backend === 'string' ? o.backend : null, speeds: (Array.isArray(o.speeds) ? o.speeds : []).flatMap((x: Measured) => { const settings = known(x.settings); return settings ? [{ ...x, settings }] : [] }) } satisfies One]] : []
    }))
    const current = this.installed(s.current) ? s.current as string : null, chosen = current && this.has(this.byId(s.chosen), current) ? s.chosen as string : current ? this.known.find((m) => this.has(m, current))?.id ?? null : null
    return { current, previous: this.installed(s.previous) ? s.previous : null, chosen, pending: this.byId(s.pending) ? s.pending : null, models, on: s.on ?? true, idleMinutes: s.idleMinutes ?? 15, checked: s.checked ?? {}, own: this.known.filter((m) => m.own) }
  }
  private readOwn(): ModelOffer[] {
    try { const { own } = JSON.parse(readFileSync(path.join(this.root, 'state.json'), 'utf8')); return (Array.isArray(own) ? own : []).filter((m: ModelOffer) => m?.own === true && typeof m.id === 'string' && Array.isArray(m.files)) } catch { return [] }
  }
  /** Where the files of each model were, also of those that are not installed any more. Whether they are still there is looked up each time. */
  private places: Record<string, Place>
  private get placesFile(): string { return this.options.places ?? path.join(this.root, 'model-folders.json') }
  private readPlaces(): Record<string, Place> {
    let old: any = {}
    try { old = JSON.parse(readFileSync(this.placesFile, 'utf8')) } catch { /* Nothing was chosen yet. */ }
    const now = this.known.flatMap(({ id }) => { const p = this.saved.models[id]?.place ?? old?.[id]; return typeof p?.folder === 'string' ? [[id, { folder: p.folder, own: p.own === true }]] : [] })
    return Object.fromEntries(now)
  }
  private remember(id: string, place: Place): void {
    const now = this.places[id]
    if (now?.folder === place.folder && now.own === place.own) return
    this.places = { ...this.places, [id]: place }
    // Without this file the user only has to choose the folder again.
    try { mkdirSync(path.dirname(this.placesFile), { recursive: true }); writeFileSync(`${this.placesFile}.new`, JSON.stringify(this.places)); renameSync(`${this.placesFile}.new`, this.placesFile) } catch { /* See above. */ }
  }
  private home(m: ModelOffer): Place { return { folder: path.join(this.options.folder ?? path.join(this.root, 'models'), m.family), own: true } }
  /** Finds the complete files of a model, by name and size: where they were, where Zorqel puts them, or beside another model. Only looks. */
  private finder(): (m: ModelOffer) => Place | null {
    // Each folder is asked once. A drive that is not connected can take long to answer.
    const there = new Map<string, boolean>(), open = (p: Place) => { const k = p.folder.toLowerCase(); if (!there.has(k)) there.set(k, existsSync(p.folder)); return there.get(k)! }, all = Object.values(this.places)
    return (m) => { const p = this.saved.models[m.id]?.place ?? this.places[m.id]; return [...(p ? [p] : []), this.home(m), ...all].find((x) => open(x) && this.complete(x.folder, m)) ?? null }
  }
  private write(part: Partial<Saved>): void {
    Object.assign(this.saved, part)
    mkdirSync(this.root, { recursive: true })
    const file = path.join(this.root, 'state.json')
    writeFileSync(`${file}.new`, JSON.stringify(this.saved))
    renameSync(`${file}.new`, file)
  }

  // ---- before the installation ----

  /** Looks at this device. Nothing is changed. */
  async check(m = this.model): Promise<Verdict> { return judge(await this.pc(), m) }
  /** Windows takes seconds to list the graphics cards, so its answer counts for a while. The free space is read again each time. */
  private async pc(): Promise<Hardware> {
    if (this.options.hardware) return this.options.hardware()
    if (!this.lastPc || Date.now() - this.lastPc.at > 120_000) this.lastPc = { at: Date.now(), what: readHardware(this.root) }
    const pc = await this.lastPc.what
    return { ...pc, free: await freeSpace(this.root) }
  }
  private lastPc: { at: number; what: Promise<Hardware> } | null = null
  private size(m = this.model): number { return m.files.reduce((n, f) => n + f.size, 0) }
  /** Every model and version that can be chosen, with an estimate for this device. */
  async choices(): Promise<StrataChoice[]> {
    const pc = await this.pc(), find = this.finder(), list = this.known.map((m) => {
      const { level, tested, reason } = judge(pc, m)
      return { id: m.id, group: m.group, model: m.model, label: m.label, name: m.name, build: m.build, about: m.about, bytes: m.memory, download: this.size(m), level, tested, reason, own: !!m.own, roomy: roomy(pc, m), recommended: false, installed: this.has(m), downloaded: !!find(m), folder: this.saved.models[m.id]?.place?.folder ?? null, begun: this.saved.pending === m.id }
    })
    for (const group of new Set(list.filter((c) => !c.own).map((c) => c.group))) { const best = recommend(list.filter((c) => c.group === group)); if (best) best.recommended = true }
    // Those on the card first, then those that share, then those that do not fit. In each part the more exact ones come first.
    const order = { well: 0, slow: 1, too_big: 2, unsupported: 3 }, groups = [...new Set(list.map((c) => c.group))]
    return list.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || order[a.level] - order[b.level] || b.bytes - a.bytes).map(({ roomy: _r, ...c }) => c)
  }
  /** What is still to be downloaded into a folder. */
  private missing(folder: string, m = this.model): number {
    return m.files.reduce((n, f) => {
      const at = path.join(folder, f.name), have = [at, `${at}.part`].find((p) => existsSync(p))
      const pieces = have ? 0 : (f.pieces ?? []).reduce((k, p) => { const x = [path.join(folder, p.name), path.join(folder, `${p.name}.part`)].find((y) => existsSync(y)); return k + (x ? statSync(x).size : 0) }, 0)
      return n + Math.max(0, f.size - (have ? statSync(have).size : pieces))
    }, 0)
  }
  /** The parts beside the model that the settings want: for pictures, and for guessing ahead. */
  private extras(m = this.model): FileOffer[] { if (m.whole) return []; const { settings } = this.saved.models[m.id] ?? FRESH; return [...(m.pictures && settings.pictures !== 'off' ? [m.pictures] : []), ...(m.drafter && settings.drafting !== 0 ? [m.drafter] : [])] }
  /** Bytes for these parts that are still to be downloaded. */
  private moreParts(folder: string, m = this.model): number { return this.extras(m).reduce((n, f) => n + (this.partFile(f, folder) ? 0 : f.size), 0) }
  /** The engines that are unpacked for a version. */
  private engines(version: string): string[] { try { return JSON.parse(readFileSync(path.join(this.folder(version), 'engines.json'), 'utf8')) } catch { return [] } }
  /** Bytes to download for the engine, and those it needs on the disk while it is unpacked. */
  private engineBytes(m: ModelOffer, use: { backend: string; variant: string } | null): { load: number | null; needs: number } {
    const release = this.releases[0]!, control = existsSync(path.join(this.folder(release.version), 'program', 'strata.py')) ? 0 : release.control
    if (this.engines(release.version).includes(m.engine)) return { load: control, needs: control * 5 + PREPARED }
    const size = use && release.sizes[m.engine]?.[use.variant || use.backend]
    // The package, its copy to ask the graphics card, and the unpacked engine.
    return size ? { load: control + size[0], needs: control * 5 + size[0] + 2 * size[1] + PREPARED } : { load: null, needs: 4 * PREPARED }
  }
  /** Why it does not fit there, or null. The model may go to another drive than the engine. */
  private async problem(place: Place, onEngineDrive: number, m: ModelOffer, use: { backend: string; variant: string } | null): Promise<string | null> {
    if (path.join(this.folder(this.releases[0]!.version), 'c').length > LONGEST) return `Zorqel's folder ${this.root} has a name that is too long for the engine. Windows allows only a certain length.`
    const drive = (p: string) => path.parse(path.resolve(p)).root, parts = this.moreParts(place.folder, m), model = place.own ? this.missing(place.folder, m) + parts : 0, engine = this.engineBytes(m, use).needs
    const same = drive(place.folder).toLowerCase() === drive(this.root).toLowerCase(), needs = [{ at: this.root, bytes: engine + (same ? model : 0) + (place.own ? 0 : parts), free: onEngineDrive }]
    if (!same && model) needs.push({ at: place.folder, bytes: model, free: await (this.options.free ?? freeSpace)(place.folder).catch(() => 0) })
    const short = needs.find((n) => n.free < n.bytes)
    return short ? `There is not enough space on drive ${drive(short.at)} ${amount(short.bytes)} are needed, and ${amount(short.free)} are free.` : null
  }
  private complete(folder: string, m: ModelOffer): boolean { return m.files.every((f) => { try { return statSync(path.join(folder, f.name)).size === f.size } catch { return false } }) }
  /** The folder with all files of the model, by name and size: this one, or one a little below it. Only looks. */
  private locate(folder: string, m: ModelOffer): string | null {
    // Hugging Face keeps the data in "blobs", and the files with their names next to it in "snapshots".
    let level = [path.basename(folder).toLowerCase() === 'blobs' ? path.dirname(folder) : folder]
    for (let depth = 0, seen = 0; depth < 5 && level.length; depth++) {
      const next: string[] = []
      for (const dir of level) {
        if (this.complete(dir, m)) return dir
        if (++seen > 500) return null
        try { for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && e.name !== OWN_FOLDER) next.push(path.join(dir, e.name)) } catch { /* Not allowed to look there. */ }
      }
      level = next
    }
    return null
  }
  /** What a chosen folder means. Files that are already there are used, also when the user was about to download them. */
  choose(folder: string, reuse: boolean, id?: string): { folder: string; reuse: boolean } {
    const m = this.byId(id) ?? this.model, found = this.locate(folder, m)
    if (found) {
      // Files that Zorqel downloaded stay its own.
      const own = [this.home(m), ...Object.values(this.places)].some((p) => p.own && p.folder === found)
      this.remember(m.id, { folder: found, own })
      return { folder: found, reuse: !own }
    }
    if (reuse) throw new Error(`The model was not found in ${folder}. Zorqel looks for ${m.files.map((f) => f.name).join(' and ')}, complete and with exactly these names.`)
    // A folder of its own, so deleting the model never touches anything else.
    return { folder: path.join(folder, OWN_FOLDER, m.family), reuse: false }
  }
  /** Everything the user should know before the installation. */
  async offer(folder: string | null, reuse: boolean, id?: string): Promise<StrataOffer> {
    const m = this.byId(id) ?? this.model, pc = await this.pc(), { level, tested, reason, note, use } = judge(pc, m), release = this.releases[0]!, { by, licence, page } = m
    // Files that are already on this device come before a download.
    const begun = this.saved.models[m.id]?.place, there = folder || reuse ? null : this.finder()(m), place = there ?? (folder ? { folder, own: !reuse } : reuse ? { ...this.home(m), own: false } : begun?.own ? begun : this.home(m))
    const at = place.folder, engine = this.engineBytes(m, use), parts = this.extras(m)
    return {
      mine: !!m.own, id: m.id, level, tested, reason, note, problem: await this.problem(place, pc.free, m, use), folder: at, own: place.own, downloaded: !(reuse && !folder) && this.complete(at, m), fresh: this.home(m).folder, home: this.root, needs: engine.needs,
      model: { name: `${m.name}, ${m.label}`, by, licence, page, size: place.own ? this.missing(at, m) : 0 },
      parts: parts.map((f) => ({ name: f === m.pictures ? 'The part for pictures' : 'The part for drafting', by, licence, page, size: this.partFile(f, at) ? 0 : f.size })),
      engine: { name: `Strata engine ${engineVersion(release, m.engine, use?.backend)}`, by: 'the Strata project', licence: use?.backend === 'cuda' ? 'MIT, and its parts by NVIDIA have their own licence' : 'MIT, and its parts by AMD have MIT and similar licences', page: 'https://github.com/Niko1221/Strata', size: engine.load }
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
  install(choice?: { folder: string; reuse: boolean; id?: string }): Promise<void> {
    return this.only(async (signal) => {
      const release = this.releases[0]!, { current: old, previous, chosen } = this.saved, m = this.byId(choice ? choice.id ?? this.model.id : this.saved.pending ?? chosen)
      if (!m) throw new Error('Choose a model first.')
      if (this.has(m, release.version) && old === release.version) throw new Error(old === release.version && chosen === m.id ? 'This version is already installed.' : 'This model is already installed.')
      const home = this.folder(release.version), wasReady = !!this.live
      let switched = false
      this.next = m
      try {
        this.set('installing', 'Checking this device')
        const pc = await this.pc(), verdict = judge(pc, m), place = choice ? { folder: path.resolve(choice.folder), own: !choice.reuse } : this.one.place
        if (!place) throw new Error('Choose where the model goes first.')
        if (!verdict.use || verdict.level === 'too_big') throw new Error(verdict.reason)
        if (m.own && place.own) throw new Error(`The files of ${m.label} are not where they were. Choose the model file again.`)
        if (!place.own) this.find(place.folder)
        const short = await this.problem(place, pc.free, m, verdict.use)
        if (short) throw new Error(short)
        this.note({ place, backend: verdict.use.backend })
        this.write({ pending: m.id })
        // Files that are already there cost no download, so they come first.
        if (!place.own) await this.files(place, signal)
        // Otherwise the engine: it is much smaller, and it can say whether the driver works before the model is downloaded.
        const engine = await this.get(release, m, verdict.use, home, signal)
        if (engine && verdict.use.backend === 'hip') await this.tryCard(engine, home, verdict.card!, signal)
        if (place.own) await this.files(place, signal)
        await this.defaultParts(signal)
        // Preparing takes much memory, and so does the test. Until here, the model before went on answering.
        switched = true
        await this.end()
        this.running = m.id
        await this.prepare(release, m, engine, place.folder, home, signal)
        await this.begin(release.version, signal)
        this.set('starting', 'Testing one answer and one tool call')
        await this.prove()
        signal.throwIfAborted()
        this.write({ current: release.version, previous: old === release.version ? previous : old, chosen: m.id, pending: null, on: true })
        // They are unpacked, and take almost 1 GB.
        for (const f of readdirSync(path.join(home, 'feed'))) if (!f.startsWith('strata-feed.json')) rmSync(path.join(home, 'feed', f), { force: true })
        this.next = null
        this.set('ready')
      } catch (e) {
        if (switched) await this.end()
        const why = signal.aborted ? 'Stopped. What is already downloaded stays, so it can go on later.' : (e as Error).message, about = old && chosen ? `${m.name}, ${m.label}: ${why}` : why
        rmSync(this.readyFile(m, release.version), { force: true })
        if (old) this.next = null
        this.running = null
        this.set(this.live ? 'ready' : signal.aborted || old ? this.rest() : 'failed', about)
        // The one before goes on, and the page still says why the new one did not work.
        if (old && wasReady && switched && !signal.aborted && !this.closed) await this.run(old, signal).then(() => this.set('ready', about), () => {})
        this.next = null
        throw new Error(why)
      }
    }, true)
  }

  /** Uses another installed model. Only one is loaded at a time. */
  switchTo(id: string): Promise<void> {
    const m = this.byId(id)
    if (this.work) throw new Error(BUSY)
    // A message that comes now waits until it is loaded.
    return (this.loading = this.only(async (signal) => {
      const { current } = this.saved
      if (!m || !current || !this.has(m)) throw new Error('This model is not installed.')
      if (this.saved.chosen === m.id) return
      await this.end()
      this.running = null
      this.missed = []
      this.seeing = false
      this.write({ chosen: m.id, on: true })
      await this.onSwitched()
      await this.run(current, signal)
    }).finally(() => { this.loading = null }))
  }

  private find(folder: string): void {
    for (const f of this.model.files) {
      const at = path.join(folder, f.name)
      if (!existsSync(at) || statSync(at).size !== f.size) throw new Error(`The model file ${f.name} is missing or not complete in ${folder}.`)
    }
  }
  /** Versions of a model can have a file in common. When it is on the same drive and was checked, it gets a second name and is not downloaded again. */
  private share(f: FileOffer, to: string): void {
    if (existsSync(to) || existsSync(`${to}.part`)) return
    for (const m of this.known) for (const same of [...m.files, ...(m.pictures ? [m.pictures] : [])]) {
      const { place } = this.saved.models[m.id] ?? FRESH, from = place?.own && same.sha256 === f.sha256 ? path.join(place.folder, same.name) : null
      if (from && from !== to && existsSync(from) && this.saved.checked[from] === stampOf(from)) try { mkdirSync(path.dirname(to), { recursive: true }); linkSync(from, to); this.write({ checked: { ...this.saved.checked, [to]: stampOf(to) } }); return } catch { /* Another drive, or one that cannot do this. It is downloaded. */ }
    }
  }
  /** A file that is stored in pieces: gets each, puts them together, and checks the whole. */
  private async join(f: FileOffer, pieces: FileOffer[], to: string, before: number, total: number, signal: AbortSignal): Promise<void> {
    const at = (p: FileOffer) => path.join(path.dirname(to), p.name), whole = `${to}.joining`
    let got = 0
    // The first piece grows into the whole file, so it does not need twice the space. If this is interrupted, that piece is made right again.
    if (existsSync(whole) && statSync(whole).size >= pieces[0]!.size) { truncateSync(whole, pieces[0]!.size); renameSync(whole, at(pieces[0]!)) }
    for (const p of pieces) {
      await download(this.fetch, { ...p, name: 'The model' }, at(p), { signal, onCheck: (n) => this.set('installing', 'Checking what is already downloaded', before + got + n, total), onProgress: (n) => this.set('installing', 'Downloading the model', before + got + n, total), ...(this.options.pause !== undefined ? { pause: this.options.pause } : {}) })
      got += p.size
    }
    this.set('installing', 'Putting the model together')
    renameSync(at(pieces[0]!), whole)
    for (const p of pieces.slice(1)) await pipeline(createReadStream(at(p)), createWriteStream(whole, { flags: 'a' }), { signal })
    if ((await hashOf(whole, signal, (n) => this.set('installing', 'Checking the model', n, f.size))) !== f.sha256) { rmSync(whole, { force: true }); throw new Error('The model is not the official file, so it was deleted. Try again.') }
    renameSync(whole, to)
    for (const p of pieces.slice(1)) rmSync(at(p), { force: true })
  }
  /** Gets the model's files, or checks those of the user. */
  private async files(place: Place, signal: AbortSignal): Promise<void> {
    if (place.own) try { mkdirSync(place.folder, { recursive: true }) } catch { throw new Error(`The folder ${place.folder} cannot be used. Choose another one.`) }
    const total = this.size()
    let before = 0
    for (const f of this.model.files) {
      const at = path.join(place.folder, f.name), checking = (n: number) => this.set('installing', place.own ? 'Checking what is already downloaded' : 'Checking your model files', before + n, total)
      if (place.own) this.share(f, at)
      if (!existsSync(at) || this.saved.checked[at] !== stampOf(at)) {
        if (place.own && f.pieces && !existsSync(at)) await this.join(f, f.pieces, at, before, total, signal)
        else if (place.own) {
          mkdirSync(path.dirname(at), { recursive: true })
          await download(this.fetch, { ...f, name: 'The model' }, at, { signal, onCheck: checking, onProgress: (n) => this.set('installing', 'Downloading the model', before + n, total), ...(this.options.pause !== undefined ? { pause: this.options.pause } : {}) })
        } else if (f.sha256 && (await hashOf(at, signal, checking)) !== f.sha256) throw new Error(`${f.name} is not the file that was tested with Zorqel, or it is damaged. Let Zorqel download the model instead.`)
        this.write({ checked: { ...this.saved.checked, [at]: stampOf(at) } })
      }
      before += f.size
    }
  }

  /** The engine's package, or null when this engine is already unpacked. */
  private async get(release: Release, m: ModelOffer | null, use: { backend: string; variant: string } | null, home: string, signal: AbortSignal): Promise<string | null> {
    const program = path.join(home, 'program'), hasProgram = existsSync(path.join(program, 'strata.py'))
    if (hasProgram && (!m || this.engines(release.version).includes(m.engine))) return null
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
    const { control, engine } = m && use ? pickPackages(release, feed, m.engine, use) : { control: controlOf(release, feed), engine: null }, wanted = [...(hasProgram ? [] : [control]), ...(engine ? [engine] : [])], total = wanted.reduce((n, p) => n + p.size, 0), at = (p: typeof control) => placeOf(release, p)!
    let before = 0
    for (const p of wanted) {
      this.set('installing', 'Downloading the engine', before, total)
      await download(this.fetch, { name: 'The engine', url: at(p).url, size: p.size, sha256: p.sha256 }, path.join(store, at(p).name), { signal, onProgress: (n) => this.set('installing', 'Downloading the engine', before + n, total), ...(this.options.pause !== undefined ? { pause: this.options.pause } : {}) })
      before += p.size
    }
    const packed = engine && path.join(store, at(engine).name)
    if (hasProgram) return packed
    this.set('installing', 'Unpacking the engine')
    const part = path.join(home, 'part')
    for (const d of [part, program]) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
    mkdirSync(part)
    await new Promise<void>((resolve, reject) => execFile(path.join(system, 'tar.exe'), ['-xf', path.join(store, at(control).name), '-C', part], { windowsHide: true, timeout: 300_000, signal }, (e) => (e ? reject(new Error('The engine could not be unpacked. The disk may be full.')) : resolve())))
    // The archive may have one folder around everything.
    const inside = readdirSync(part), from = existsSync(path.join(part, 'strata.py')) ? part : path.join(part, inside[0] ?? '')
    if (!existsSync(path.join(from, 'strata.py')) || !existsSync(path.join(from, 'setup.py'))) throw new Error('The engine is not complete.')
    renameSync(from, program)
    rmSync(part, { recursive: true, force: true, maxRetries: 5 })
    return packed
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
    if (works === false) throw new Error(`The engine cannot use ${card.name} with the installed driver (${card.driver || 'unknown'}). Get the newest driver from AMD, restart the device and try again.`)
    if (works) writeFileSync(mark, asked)
  }

  /** Strata unpacks its engine and prepares the model. It starts nothing, and it cannot reach the internet by the usual ways. */
  private async prepare(release: Release, m: ModelOffer, engine: string | null, files: string, home: string, signal: AbortSignal): Promise<void> {
    this.set('installing', 'Preparing the model')
    const install = path.join(home, 'install'), program = path.join(home, 'program'), base = { STRATA_CONTROL_INSTALL: '1', STRATA_NEED_ENGINE: '1', PYTHONPATH: program }
    // The set-up installs the other engines itself. This one has a command of its own, which checks the signature and every file again.
    if (engine && m.engine === 'strata') {
      const code = await this.wait(this.spawn(home, ['strata.py', 'components', 'install-file', engine, '--output', 'jsonl'], base), () => {}, signal)
      signal.throwIfAborted()
      if (code !== 0) throw new Error(`Strata could not install its engine for this model.${last(this.log)}`)
    }
    const child = this.spawn(home, ['setup.py', '--yes', '--no-start', '--family', m.family, '--model', m.build, ...(m.own ? this.ownArgs(m, files) : ['--gguf-dir', files]), '--data-dir', path.join(home, 'data'), '--feed', path.join(home, 'feed'), '--vision', m.whole ? 'yes' : 'no',
      // The others work out themselves how much fits on the card.
      ...(m.engine === 'q4_lite' || m.engine === 'glimmer' ? ['--context', String(m.context), '--mtp', 'off'] : []),
      // Its drafting part would have to be downloaded from the makers and converted.
      ...(m.whole && m.engine === 'strata' ? ['--mtp', 'off'] : []), '--host', '127.0.0.1', '--port', '8123', '--no-browser', '--output', 'jsonl'], base)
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
    writeFileSync(path.join(home, 'engines.json'), JSON.stringify([...new Set([...this.engines(release.version), m.engine])]))
    const ready = this.readyFile(m, release.version)
    mkdirSync(path.dirname(ready), { recursive: true })
    writeFileSync(ready, JSON.stringify({ version: release.version, profile: path.basename(profile) }))
  }

  /** The set-up takes files it does not know under a name of their own, and runs them like the build that was named. */
  private ownArgs(m: ModelOffer, folder: string): string[] {
    const at = (i: number) => path.join(folder, m.files[i]!.name)
    // This family looks for its files by name, so each gets its role.
    return ['--gguf-dir', at(0), '--custom-label', m.label, ...(m.engine === 'q4_lite' ? m.files.slice(0, 2).flatMap((_f, i) => ['--gguf-file', `shard${i + 1}=${at(i)}`]) : [])]
  }

  // ---- files of the user ----

  /**
   * Asks Strata whether it can run a file, or what is in a folder, and adds the model to the list. Nothing is copied or changed. Returns the model's id.
   * Strata has two checks. "scan" knows the files by their size and their header, whatever they are called, also of changed models. "models import" knows some more kinds.
   */
  async addOwn(chosen: string): Promise<string> {
    const found = await this.only(async (signal) => {
      const release = this.releases[0]!, home = this.folder(release.version), program = path.join(home, 'program')
      if (!existsSync(path.join(program, 'strata.py'))) { mkdirSync(home, { recursive: true }); try { await this.get(release, null, null, home, signal) } finally { this.set(this.live ? 'ready' : this.rest()) } }
      const python = (this.options.python ?? ((p) => path.join(p, 'python', 'python.exe')))(program)
      // Not through listen(), so the names of the user's files never get into the log.
      const ask = async (args: string[]): Promise<unknown> => {
        const said = await new Promise<string>((resolve) => execFile(python, [path.join(program, 'strata.py'), ...args, '--output', 'json'], { cwd: program, env: this.env(home, { PYTHONPATH: program }), windowsHide: true, encoding: 'utf8', timeout: 120_000, maxBuffer: 20_000_000, signal }, (_e, out) => resolve(String(out))))
        signal.throwIfAborted()
        try { return JSON.parse(said.split(/\r?\n/).find((l) => l.startsWith('{')) ?? '') } catch { return null }
      }
      const scan = SCAN.safeParse(await ask(['scan', chosen])).data
      // A file that is not one of them is not replaced by its neighbour.
      const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
      if (scan?.use && (statSync(chosen, { throwIfNoEntry: false })?.isDirectory() || Object.values(scan.use.files).some((x) => same(x, chosen)))) {
        // The order of the parts, whatever the files are called.
        const roles = Object.entries(scan.use.files).filter(([role]) => role !== 'mmproj' && role !== 'mtp').sort(([a], [b]) => a.localeCompare(b)), folder = scan.use.gguf_dir
        return { family: scan.use.family, build: scan.use.model, folder, files: roles.map(([, file]) => ({ name: path.relative(folder, file), size: statSync(file).size })) }
      }
      if (scan?.choices.length) throw new Error(`There are several models here. Choose the folder or the file of the one you want: ${scan.choices.slice(0, 6).map((c) => path.basename(c)).join(', ')}.`)
      const plan = PLAN.safeParse(await ask(['models', 'import', chosen, '--plan'])).data, p = plan?.plan, c = p?.candidate_selection
      if (!plan) throw new Error('No model was found there. Choose the .gguf file of a model, or the folder with all its parts.')
      if (!plan.ok || !p || !c) throw new Error(`The engine cannot run this model. ${[...new Set([...(p?.plain_issues ?? []), ...(plan.error ? [typeof plan.error === 'string' ? plan.error : plan.error.message ?? ''] : [])])].filter(Boolean).map((x) => `${x[0]!.toUpperCase()}${x.slice(1).replace(/\.$/, '')}.`).join(' ') || 'Its kind is not known.'}`)
      return { family: c.family, build: c.model, folder: p.model_dir, files: p.files.map((x) => ({ name: path.basename(x.name), size: x.bytes })) }
    })
    const { folder } = found, like = this.catalog.filter((m) => m.family === found.family), known = like.find((m) => m.build === found.build)
    if (known && this.complete(folder, known)) { this.remember(known.id, { folder, own: false }); this.onChange(this.state()); return known.id }
    const files = found.files.map((f) => ({ ...f, url: '', sha256: '' })), first = files[0]
    if (!like.length || !first) throw new Error('The engine knows this kind of model, but Zorqel cannot load it yet.')
    // Strata's own form of Qwen4 has to fit completely on most graphics cards, and needs another way to start.
    if (like[0]!.engine === 'q4_lite' && /\.strata$/i.test(first.name)) throw new Error('Zorqel cannot load .strata files of Qwen4. Choose a version of the model in .gguf files.')
    // Of Qwen4, the second file holds tables that stay on the disk.
    const memory = like[0]!.engine === 'q4_lite' ? first.size : files.reduce((n, f) => n + f.size, 0)
    // Made smaller in the same way, such as IQ4_XS. Otherwise the one with the nearest size.
    const way = /I?Q\d[A-Z0-9_]*$/i.exec(found.build)?.[0], same = like.filter((m) => way && m.build.endsWith(`-${way}`)), near = known ?? (same.length ? same : like).reduce((a, b) => (Math.abs(b.memory - memory) < Math.abs(a.memory - memory) ? b : a))
    const label = path.basename(first.name).replace(/\.(gguf|strata)$/i, '').replace(/-\d{5}-of-\d{5}$/, '').slice(0, 80), id = `own/${createHash('sha256').update(path.join(folder, first.name).toLowerCase()).digest('hex').slice(0, 12)}`
    const m: ModelOffer = { ...near, id, group: 'own', model: 'Your own files', name: 'Your own file', by: 'somebody else', licence: 'not known to Zorqel', page: '', label, about: `Runs like ${near.name}, ${near.label}`, ran: [], files, memory, own: true }
    this.known = [...this.known.filter((x) => x.id !== id), m]
    this.write({ own: this.known.filter((x) => x.own) })
    this.remember(id, { folder, own: false })
    this.onChange(this.state())
    return id
  }
  /** Only from the list. The files stay. */
  private dropOwn(m: ModelOffer): void {
    if (!m.own) return
    this.known = this.known.filter((x) => x !== m)
    const { [m.id]: _gone, ...places } = this.places
    this.places = places
    this.write({ own: this.known.filter((x) => x.own) })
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

  /** What the device has left while the model is loaded. null: it is not loaded, so it takes nothing. */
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
      if (this.one.place) this.find(this.one.place.folder)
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
    const home = this.folder(version), m = this.model, { settings } = this.one, LEVELS = levelsOf(m.engine)
    this.running = m.id
    const own = this.ownProfile(m, version)
    const args = Array.isArray(own.args) ? own.args.map(String) : [], { parts, notes } = await this.parts(home, args[args.indexOf('--native') + 1] ?? '', signal)
    const at = (level: number) => profile(own, LEVELS[level]!.args, settings, parts, LEVELS[level]!.plain, m.engine, m.whole)
    let before = ''
    for (let level = exactly ? 0 : Math.min(this.one.levels[version] ?? 0, LEVELS.length - 1); ; level++) {
      const use = at(level), text = JSON.stringify(use)
      // A step that changes nothing for these settings is left out.
      if (text !== before) {
        this.set('starting', level ? 'Loading the model with lower settings' : 'Loading the model')
        const failed = await this.launch(home, use, signal)
        signal.throwIfAborted()
        if (!failed) {
          this.missed = [...notes, ...less(at(0), use)]
          // The set-up of the large models puts them in itself.
          this.seeing = !!parts.pictures || (!!m.whole && /mmproj|Vision/.test(JSON.stringify(own)))
          this.note({ levels: { ...this.one.levels, [version]: level }, ...(level ? {} : { worked: settings }) })
          return
        }
        if (!failed.memory) throw new Error(failed.text)
        if (exactly) throw new Error('These settings need more memory than is free now. Choose a smaller context or fewer extras, or close other programs.')
      }
      before = text
      if (level === LEVELS.length - 1) throw new Error('There is not enough memory for the model, also with the lowest settings. Close other programs and try again.')
    }
  }

  /** The settings that Strata wrote when it prepared the model. */
  private ownProfile(m: ModelOffer, version: string): Record<string, unknown> {
    return JSON.parse(readFileSync(path.join(this.folder(version), 'install', path.basename(JSON.parse(readFileSync(this.readyFile(m, version), 'utf8')).profile)), 'utf8'))
  }

  // ---- parts that some settings need ----

  /** A part that is already there: next to the model, one folder above it as on Hugging Face, or in Zorqel's own folder for them. */
  private partFile(p: FileOffer, folder = this.one.place?.folder): string | null {
    return [folder, folder && path.dirname(folder), path.join(this.root, 'pictures')].flatMap((d) => (d ? [path.join(d, p.name)] : [])).find((f) => { try { return statSync(f).size === p.size } catch { return false } }) ?? null
  }
  private pictureFile(): string | null { return this.model.pictures ? this.partFile(this.model.pictures) : null }
  /** The same, but only with the right checksum. */
  private async rightPart(p: FileOffer | undefined, signal: AbortSignal): Promise<string | null> {
    const file = p && this.partFile(p)
    if (!file) return null
    if (this.saved.checked[file] === stampOf(file)) return file
    if ((await hashOf(file, signal, (n) => this.set(this.installing ? 'installing' : 'starting', `Checking ${this.partName(p)}`, n, p.size))) !== p.sha256) return null
    this.write({ checked: { ...this.saved.checked, [file]: stampOf(file) } })
    return file
  }
  private partName(p: FileOffer): string { return p === this.model.drafter ? 'the part for drafting' : 'the part for pictures' }
  /** Finds a part, or downloads it. A file of the user is only read. */
  private async getPart(p: FileOffer | undefined, signal: AbortSignal): Promise<void> {
    if (!p) throw new Error('This model cannot see pictures.')
    if (await this.rightPart(p, signal)) return
    const found = this.partFile(p), { place } = this.one, folder = place?.own ? place.folder : path.join(this.root, 'pictures'), to = path.join(folder, p.name)
    if (found && found !== to) throw new Error(`${p.name} in ${path.dirname(found)} is not the file that was tested with Zorqel, or it is damaged. Move it away, and Zorqel downloads the right one.`)
    mkdirSync(folder, { recursive: true })
    this.share(p, to)
    if (await this.rightPart(p, signal)) return
    const have = existsSync(`${to}.part`) ? statSync(`${to}.part`).size : 0, free = await (this.options.free ?? freeSpace)(folder)
    if (free < p.size - have) throw new Error(`There is not enough space on drive ${path.parse(folder).root} ${amount(p.size - have)} are needed, and ${amount(free)} are free.`)
    const name = this.partName(p)
    await download(this.fetch, { ...p, name: name[0]!.toUpperCase() + name.slice(1) }, to, { signal, onProgress: (n) => this.set('installing', `Downloading ${name}`, n, p.size), ...(this.options.pause !== undefined ? { pause: this.options.pause } : {}) })
    this.write({ checked: { ...this.saved.checked, [to]: stampOf(to) } })
  }
  /** Pictures and drafting are on by default, but only somebody who chose them has to wait for them. Without these parts the model still works. */
  private async defaultParts(signal: AbortSignal): Promise<void> {
    for (const p of this.extras()) await this.getPart(p, signal).catch(() => signal.throwIfAborted())
  }
  private draftName(m: ModelOffer): string { return m === this.first ? 'draft' : m.own ? `draft-${m.id.replace('/', '-')}` : `draft-${m.build}` }
  /** Strata's own tool copies the draft layer out of the model file. That takes seconds, and nothing is downloaded. */
  private async getDraft(home: string, model: string, signal: AbortSignal): Promise<string | null> {
    const folder = path.join(home, 'data', this.draftName(this.model)), part = `${folder}.new`, program = path.join(home, 'program'), words = this.one.settings.draftWords ?? 'cjk'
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
    const { settings } = this.one, m = this.model, notes: string[] = [], ahead = m.drafts ?? 0, parts: Parts = { draft: null, drafter: null, pictures: null }
    await this.end()
    if (m.drafter && settings.drafting !== 0) {
      parts.drafter = await this.rightPart(m.drafter, signal)
      if (!parts.drafter) notes.push('no drafting, because its part is missing. Choose "On" and save, and Zorqel downloads it')
    } else if (ahead && m.engine === 'q4_lite' && settings.drafting !== 0) {
      const folder = await this.getDraft(home, model, signal)
      if (folder) parts.draft = { folder, ahead }; else notes.push('no drafting, because its part could not be made')
    }
    if (m.pictures && settings.pictures !== 'off') {
      const file = await this.rightPart(m.pictures, signal)
      if (file) parts.pictures = { file }; else notes.push('no pictures, because their part is missing. Choose "Read by the graphics card" and save, and Zorqel downloads it')
    }
    return { parts, notes }
  }

  /** Saves the settings and loads the model with them. When the model is stopped, it stays so. */
  configure(raw: unknown): Promise<void> {
    const settings = checkLoad(raw), m = this.model, odd = Object.entries(settings).find(([k, v]) => v !== null && !m.fields.includes(k as LoadKey))
    if (odd) throw new Error(`"${odd[0]}" is not a setting of ${m.name}.`)
    if (this.work) throw new Error(BUSY)
    // A message that comes now waits until the model is loaded again.
    return (this.loading = this.only(async (signal) => {
      const { current, on } = this.saved
      if (!current) throw new Error('The built-in model is not installed.')
      for (const [p, chosen] of [[settings.pictures === 'off' ? null : m.pictures ?? (settings.pictures ? undefined : null), settings.pictures], [settings.drafting === 0 ? null : m.drafter ?? null, settings.drafting]] as const) if (p !== null) try { await this.getPart(p, signal) } catch (e) {
        // Nobody asked for it, so the other settings are used without it.
        if (chosen || signal.aborted) {
          // The model goes on as before.
          this.set(this.live ? 'ready' : this.rest(), `${signal.aborted ? 'Stopped.' : (e as Error).message} The settings did not change.`)
          throw signal.aborted ? new Error('Stopped.') : e
        }
      }
      this.installing = false
      // Before the settings are saved, so the page never shows them as loaded while the old engine still ends.
      if (on) this.set('starting', 'Loading the model')
      this.note({ settings, levels: { ...this.one.levels, [current]: 0 } })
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
        this.note({ speeds: [{ at: Date.now(), settings: this.one.settings, lowered: this.state().lowered, reading: mean(found.reading), code: mean(found.code), text: mean(found.text) }, ...this.one.speeds].slice(0, 8) })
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
    // It must want the key. Otherwise every program on this device could use it.
    const ask = (auth: boolean) => this.fetch(`${address.baseUrl}/models`, { headers: auth ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(15_000), redirect: 'error' }).catch(() => null)
    const open = await ask(false), own = await ask(true), modelId = own?.ok ? ((await own.json().catch(() => null)) as any)?.data?.[0]?.id : null
    if (open?.status !== 401 || typeof modelId !== 'string') return { memory: false, text: 'The engine started, but did not answer as it should.' }
    if (over) return { memory: false, text: 'The engine stopped right after its start.' }
    this.note({ modelId })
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
      const { current, previous, chosen } = this.saved
      if (!current || !this.listed(previous) || !this.has(this.byId(chosen), previous)) throw new Error('There is no earlier version to go back to.')
      const wasReady = !!this.live
      await this.end()
      this.write({ current: previous, previous: current })
      this.set(this.rest())
      if (wasReady) await this.run(previous, signal)
    })
  }

  /**
   * Deletes one model, the one that is meant when nothing is named. With the last one, the engine goes too, with its logs and all it prepared.
   * files: also the model's files, but only when Zorqel downloaded them.
   */
  remove({ files, id }: { files: boolean; id?: string | undefined }): Promise<void> {
    return this.only(async () => {
      const m = this.byId(id) ?? this.byId(this.saved.pending && !this.saved.current ? this.saved.pending : this.saved.chosen) ?? this.model, others = this.known.filter((x) => x !== m && this.has(x)), { idleMinutes } = this.saved
      const was = this.saved.models[m.id] ?? FRESH, inUse = this.saved.chosen === m.id || !others.length
      // Only its files are here. Nothing else has to change.
      if (!this.saved.models[m.id]) { const at = this.finder()(m); if (files && at?.own) this.deleteFiles(m, at); this.dropOwn(m); this.onChange(this.state()); return }
      if (inUse) { await this.end(); this.missed = [] }
      if (files) this.deleteFiles(m)
      if (!others.length) {
        for (const r of this.releases) rmSync(this.folder(r.version), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
        // Of other installations that were begun and are not wanted either.
        if (files) for (const x of this.known) if (x !== m && this.saved.models[x.id]) this.deleteFiles(x)
        if (files) rmSync(path.join(this.root, 'pictures'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
        this.saved = { current: null, previous: null, chosen: null, pending: null, models: {}, on: true, idleMinutes, checked: Object.fromEntries(Object.entries(this.saved.checked).filter(([f]) => existsSync(f))), own: this.saved.own }
        this.dropOwn(m)
        if (existsSync(this.root)) this.write({})
        await this.onRemoved()
        this.running = null
        this.set('none')
        return
      }
      for (const { version } of this.releases) this.forget(m, version)
      const { [m.id]: _gone, ...models } = this.saved.models
      this.write({ models, pending: this.saved.pending === m.id ? null : this.saved.pending, ...(inUse && { chosen: others[0]!.id }) })
      if (inUse) this.running = null
      this.dropOwn(m)
      await this.onRemoved(was.modelId)
      this.set(this.live ? 'ready' : this.rest())
    })
  }
  /** What was prepared for a model. The engine stays, because another model may need it. */
  private forget(m: ModelOffer, version: string): void {
    const home = this.folder(version), ready = this.readyFile(m, version), gone = (at: string) => rmSync(at, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    if (!existsSync(ready)) return
    try {
      const own = this.ownProfile(m, version), packs = path.join(home, 'data', 'packs') + path.sep, at = path.resolve(String(own.tokenizer ?? ''))
      // Only a folder that Strata made for this model.
      if (at.startsWith(packs)) gone(path.join(packs, path.relative(packs, at).split(path.sep)[0]!))
      gone(path.join(home, 'install', path.basename(JSON.parse(readFileSync(ready, 'utf8')).profile)))
    } catch { /* It goes with the engine. */ }
    gone(path.join(home, 'data', this.draftName(m)))
    gone(ready)
  }
  /** Files that Zorqel downloaded, except those that another model uses. */
  private deleteFiles(m: ModelOffer, place = this.saved.models[m.id]?.place): void {
    const all = (x: ModelOffer) => [...x.files, ...x.files.flatMap((f) => f.pieces ?? []), ...(x.pictures ? [x.pictures] : []), ...(x.drafter ? [x.drafter] : [])]
    const used = (folder: string, name: string) => this.known.some((x) => x !== m && all(x).some((f) => f.name === name) && (this.saved.models[x.id] ? this.saved.models[x.id]!.place?.folder === folder || folder === path.join(this.root, 'pictures') : this.places[x.id]?.folder === folder && this.complete(folder, x)))
    for (const folder of [...(place?.own ? [place.folder] : []), path.join(this.root, 'pictures')]) {
      for (const f of all(m)) if (!used(folder, f.name)) for (const end of ['', '.part', '.joining']) rmSync(path.join(folder, f.name + end), { force: true, maxRetries: 10, retryDelay: 200 })
      for (const sub of new Set(all(m).map((f) => path.dirname(f.name)).filter((d) => d !== '.'))) try { rmdirSync(path.join(folder, sub)) } catch { /* It stays. */ }
      // Only when nothing else is in it.
      try { rmdirSync(folder) } catch { /* It stays. */ }
    }
  }

  async dispose(): Promise<void> { this.closed = true; clearInterval(this.timer); await this.halt() }
}

/** Settings from the file, or null when they are damaged. */
const known = (raw: unknown): LoadSettings | null => { try { return raw ? checkLoad(raw) : null } catch { return null } }

const last = (log: string[]): string => { const line = log.findLast((l) => /error|failed|\[X\]/i.test(l)); return line ? ` It said: ${line.trim().slice(0, 300)}` : '' }
const freePort = (): Promise<number> => new Promise((resolve, reject) => { const s = createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)) }) })
