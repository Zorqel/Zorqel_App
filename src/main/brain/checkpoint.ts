import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createTwoFilesPatch, structuredPatch } from 'diff'
import type { ChangedFile, FileDiff, UndoResult } from '../../shared/types'
import { insideFolder } from './policy'

/** Rebuilt by tools, often huge, or (.git) never ours to touch. The app lists what was left out. */
export const SKIPPED_FOLDERS = ['node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__', '.gradle', '.next', '.turbo']
export interface Limits { files: number; bytes: number; fileBytes: number }
export const LIMITS: Limits = { files: 50_000, bytes: 2_000_000_000, fileBytes: 50_000_000 }
const MAX_DIFF = 1_000_000

/** Virus scanners and editors lock files for a moment. Such a file must not drop out of undo, so the step is tried again. */
export async function patiently<T>(work: () => Promise<T>, waits = [20, 60, 150, 400, 1000]): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await work() } catch (error) {
      if (i >= waits.length || !['EBUSY', 'EPERM', 'EACCES', 'EMFILE'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await new Promise((r) => setTimeout(r, waits[i]))
    }
  }
}
class StoreError extends Error {}

/** Stores each file version once, named by its hash. */
export class BlobStore {
  constructor(readonly dir: string) {}
  private file(hash: string): string { return path.join(this.dir, hash.slice(0, 2), hash) }

  /** Without a stored version there is no undo, so a problem here stops the work instead of leaving a file out. */
  async put(bytes: Buffer): Promise<string> {
    try { return await patiently(() => this.write(bytes)) } catch (error) { throw new StoreError(`Zorqel could not store a copy of a file, so undo would not be safe: ${(error as Error).message}`) }
  }

  private async write(bytes: Buffer): Promise<string> {
    const hash = createHash('sha256').update(bytes).digest('hex')
    const file = this.file(hash)
    if (!existsSync(file)) {
      await fs.mkdir(path.dirname(file), { recursive: true })
      const temp = `${file}.${randomUUID()}`
      const handle = await fs.open(temp, 'wx')
      try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
      // Two files with the same content may arrive together. The first one is enough.
      await fs.rename(temp, file).catch(async (error) => { await fs.rm(temp, { force: true }); if (!existsSync(file)) throw error })
    }
    return hash
  }

  async get(hash: string): Promise<Buffer> {
    const bytes = await fs.readFile(this.file(hash))
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('A stored file version is damaged.')
    return bytes
  }

  /** Removes every version that no open checkpoint needs. */
  async sweep(keep: Set<string>): Promise<void> {
    for (const group of await fs.readdir(this.dir).catch(() => [])) {
      for (const name of await fs.readdir(path.join(this.dir, group)).catch(() => [])) if (!keep.has(name)) await fs.rm(path.join(this.dir, group, name), { force: true })
    }
  }
}

interface Touched { after: string | null; conflict: boolean }
interface Saved {
  folder: string
  base: Record<string, string>; dirs: string[]; skipped: string[]
  /** Names that existed but could not be stored. Zorqel never deletes or changes these. */
  uncovered: string[]
  touched: Record<string, Touched>; newDirs: string[]; goneDirs: string[]
  /** False while a tool may be changing files. If the app dies then, nobody can tell who made a change. */
  settled: boolean
  /** Versions that the user can still take back, after Zorqel restored a better one. */
  kept?: string[]
}
interface Seen { hash: string; stamp: string }
interface Look { files: Map<string, Seen>; dirs: Set<string>; skipped: string[]; uncovered: string[] }

/**
 * Remembers every file as it was before a task and who changed what since then.
 * Only changes made while one of the agent's tools ran count as the agent's. Everything else is the user's and is never undone silently.
 */
export class Checkpoint {
  private seen = new Map<string, Seen>()
  private seenDirs = new Set<string>()
  private counts = new Map<string, { additions: number; deletions: number; binary: boolean }>()

  private constructor(private file: string, private blobs: BlobStore, private s: Saved, private limits: Limits) {}

  static async create(file: string, folder: string, blobs: BlobStore, limits = LIMITS): Promise<Checkpoint> {
    const c = new Checkpoint(file, blobs, { folder, base: {}, dirs: [], skipped: [], uncovered: [], touched: {}, newDirs: [], goneDirs: [], settled: true }, limits)
    const { files, dirs, skipped, uncovered } = await c.walk()
    c.seen = files
    c.seenDirs = dirs
    c.s.base = Object.fromEntries([...files].map(([name, f]) => [name, f.hash]))
    c.s.dirs = [...dirs]
    c.s.skipped = skipped
    c.s.uncovered = uncovered
    c.save()
    return c
  }

  static async load(file: string, blobs: BlobStore, limits = LIMITS): Promise<Checkpoint> {
    const s = JSON.parse(readFileSync(file, 'utf8')) as Saved
    const c = new Checkpoint(file, blobs, s, limits)
    for (const [name, hash] of Object.entries(s.base)) c.seen.set(name, { hash, stamp: '' })
    for (const [name, t] of Object.entries(s.touched)) { if (t.after) c.seen.set(name, { hash: t.after, stamp: '' }); else c.seen.delete(name) }
    c.seenDirs = new Set([...s.dirs, ...s.newDirs].filter((d) => !s.goneDirs.includes(d)))
    await c.observe(s.settled ? 'user' : 'unknown')
    c.settle(true)
    return c
  }

  static hashes(file: string): string[] {
    const s = JSON.parse(readFileSync(file, 'utf8')) as Saved
    return [...Object.values(s.base), ...Object.values(s.touched).flatMap((t) => (t.after ? [t.after] : [])), ...(s.kept ?? [])]
  }

  get skipped(): string[] { return this.s.skipped }
  settle(settled: boolean): void { this.s.settled = settled; this.save() }

  private save(): void {
    const temp = `${this.file}.tmp`
    writeFileSync(temp, JSON.stringify(this.s), { flush: true })
    renameSync(temp, this.file)
  }

  /** Looks for changes since the last look and records who made them. With `only`, looks at just those files. */
  async observe(who: 'user' | 'agent' | 'unknown', only?: string[]): Promise<boolean> {
    const now = only ? await this.look(only) : await this.walk()
    const { base, touched } = this.s
    if (who === 'user') for (const name of now.uncovered) if (!this.s.uncovered.includes(name) && !(name in base) && !(name in touched)) this.s.uncovered.push(name)
    const uncovered = new Set(this.s.uncovered)
    const covered = (name: string) => { for (let at = name; at !== '.'; at = path.posix.dirname(at)) if (uncovered.has(at)) return false; return true }
    let changed = false
    for (const name of only ?? new Set([...this.seen.keys(), ...now.files.keys()])) {
      const hash = now.files.get(name)?.hash ?? null
      if (hash === (this.seen.get(name)?.hash ?? null) || !covered(name)) continue
      changed = true
      const old = touched[name]
      if (who === 'user' && !old) { if (hash) base[name] = hash; else delete base[name] }
      else if (hash === (base[name] ?? null)) delete touched[name]
      else if (who === 'user') old!.conflict = hash !== old!.after
      else touched[name] = { after: hash, conflict: who === 'unknown' || (old?.conflict ?? false) }
    }
    const { dirs, newDirs, goneDirs } = this.s
    for (const d of now.dirs) {
      if (this.seenDirs.has(d) || !covered(d)) continue
      changed = true
      if (goneDirs.includes(d)) this.s.goneDirs = this.s.goneDirs.filter((x) => x !== d)
      else (who === 'user' ? dirs : newDirs).push(d)
    }
    if (!only) for (const d of this.seenDirs) {
      if (now.dirs.has(d)) continue
      changed = true
      if (newDirs.includes(d)) this.s.newDirs = this.s.newDirs.filter((x) => x !== d)
      else if (who === 'user') this.s.dirs = this.s.dirs.filter((x) => x !== d)
      else this.s.goneDirs.push(d)
    }
    if (only) {
      for (const name of only) { const f = now.files.get(name); if (f) this.seen.set(name, f); else this.seen.delete(name) }
      for (const d of now.dirs) this.seenDirs.add(d)
    } else { this.seen = now.files; this.seenDirs = now.dirs; this.s.skipped = now.skipped }
    if (changed) this.save()
    return changed
  }

  /** The current version of one file, or null. Used to notice an edit that happened while an approval was open. */
  async version(name: string): Promise<string | null> { return (await this.look([name])).files.get(name)?.hash ?? null }

  /** Changes whenever a file does. */
  digest(): string { return createHash('sha256').update(JSON.stringify([...this.seen].map(([name, f]) => [name, f.hash]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)))).digest('hex') }
  current(name: string): string | null { return this.seen.get(name)?.hash ?? null }
  versions(names: string[]): Record<string, string> { return Object.fromEntries(names.map((n) => [n, this.current(n) ?? 'deleted'])) }
  files(): string[] { return [...this.seen.keys()] }

  async changes(): Promise<ChangedFile[]> {
    return Promise.all(Object.keys(this.s.touched).sort().map(async (file) => {
      const before = this.s.base[file], now = this.seen.get(file)?.hash
      const key = `${before}:${now}`
      let count = this.counts.get(key)
      if (!count) { const { additions, deletions, binary } = await this.diff(file); this.counts.set(key, (count = { additions, deletions, binary })) }
      return { file, status: !before ? 'added' as const : !now ? 'deleted' as const : 'modified' as const, conflict: this.s.touched[file]!.conflict, ...count }
    }))
  }

  async diff(file: string): Promise<FileDiff> {
    if (!Object.hasOwn(this.s.touched, file)) throw new Error('This file is not in the list of changes.')
    const [a, b] = await Promise.all([this.s.base[file], this.seen.get(file)?.hash].map((h) => (h ? this.blobs.get(h) : Buffer.alloc(0))))
    if (a!.length > MAX_DIFF || b!.length > MAX_DIFF || a!.includes(0) || b!.includes(0)) return { patch: '', additions: 0, deletions: 0, binary: true }
    const [x, y] = [a!.toString('utf8'), b!.toString('utf8')]
    const options = { context: 3, timeout: 2000 }
    const parts = structuredPatch(file, file, x, y, '', '', options)
    const patch = parts && createTwoFilesPatch(file, file, x, y, '', '', options)
    if (!parts || !patch) return { patch: '', additions: 0, deletions: 0, binary: true }
    const lines = parts.hunks.flatMap((h) => h.lines)
    return { patch, additions: lines.filter((l) => l.startsWith('+')).length, deletions: lines.filter((l) => l.startsWith('-')).length, binary: false }
  }

  /** Puts files back. Files the user changed after the agent are kept, unless they are in `force`. */
  async undo(files: string[] | null, force: string[] = []): Promise<UndoResult> {
    await this.observe('user')
    const { base, touched } = this.s
    const result: UndoResult = { restored: [], kept: [], failed: [] }
    const chosen = Object.keys(touched).filter((f) => (!files || files.includes(f)) && (!touched[f]!.conflict || force.includes(f) || !result.kept.push(f)))
    // Removing first makes room for a file that replaced a folder, and handles names that differ only in upper and lower case.
    chosen.sort((a, b) => Number(!!base[a]) - Number(!!base[b]))
    this.s.settled = false
    this.save()
    if (!files) for (const d of [...this.s.goneDirs].sort()) await this.guarded(d, (full) => fs.mkdir(full, { recursive: true })).catch(() => {})
    for (const name of chosen) {
      try {
        await this.guarded(name, async (full) => {
          const hash = base[name]
          if (!hash) return fs.rm(full, { force: true })
          await fs.mkdir(path.dirname(full), { recursive: true })
          await overwrite(full, await this.blobs.get(hash))
          if (createHash('sha256').update(await fs.readFile(full)).digest('hex') !== hash) throw new Error('The restored file does not match.')
        })
        if (!base[name]) for (let d = path.posix.dirname(name); this.s.newDirs.includes(d); d = path.posix.dirname(d)) if (!(await this.removeEmpty(d))) break
        const f = (await this.look([name])).files.get(name)
        if (f) this.seen.set(name, f); else this.seen.delete(name)
        delete touched[name]
        result.restored.push(name)
      } catch (error) { result.failed.push({ file: name, reason: (error as NodeJS.ErrnoException).code === 'EBUSY' ? 'Another program is using it.' : (error as Error).message }) }
    }
    if (!files) for (const d of [...this.s.newDirs].sort((a, b) => b.length - a.length)) await this.removeEmpty(d)
    await this.observe('user')
    this.settle(true)
    return result
  }

  /**
   * Puts the changed files into another state of this task. `want` lists each file's version; files it does not name go back to the start.
   * Files that the user changed too are left alone. Returns the versions before, so that this can be taken back.
   */
  async restore(want: Record<string, string>, only?: string[]): Promise<Record<string, string>> {
    await this.observe('user')
    const { base, touched } = this.s, before: Record<string, string> = {}
    const names = [...new Set([...Object.keys(touched), ...Object.keys(want)])].filter((n) => (!only || only.includes(n)) && !touched[n]?.conflict)
    const target = (n: string) => want[n] ?? base[n] ?? 'deleted'
    names.sort((a, b) => Number(target(a) !== 'deleted') - Number(target(b) !== 'deleted'))
    this.settle(false)
    for (const name of names) {
      const now = this.current(name) ?? 'deleted', hash = target(name)
      if (now === hash) continue
      // Read first, so a damaged copy changes nothing.
      const bytes = hash === 'deleted' ? null : await this.blobs.get(hash)
      await this.guarded(name, async (full) => {
        if (!bytes) return fs.rm(full, { force: true })
        await fs.mkdir(path.dirname(full), { recursive: true })
        await overwrite(full, bytes)
      })
      before[name] = now
    }
    if (Object.keys(before).length) await this.observe('agent', Object.keys(before))
    this.s.kept = [...new Set([...(this.s.kept ?? []), ...Object.values(before).filter((h) => h !== 'deleted')])]
    this.settle(true)
    return before
  }

  private async removeEmpty(dir: string): Promise<boolean> {
    try { await this.guarded(dir, (full) => fs.rmdir(full)) } catch { return false }
    this.s.newDirs = this.s.newDirs.filter((x) => x !== dir)
    this.seenDirs.delete(dir)
    return true
  }

  /** Refuses to follow a link that would lead outside the project. */
  private async guarded<T>(name: string, work: (full: string) => Promise<T>): Promise<T> {
    const full = path.join(this.s.folder, name)
    if (!insideFolder(this.s.folder, path.dirname(full))) throw new Error('Its folder now points outside the project.')
    if ((await fs.lstat(full).catch(() => null))?.isSymbolicLink()) throw new Error('It was replaced by a link.')
    return work(full)
  }

  private async look(names: string[]): Promise<Look> {
    const files = new Map<string, Seen>(), dirs = new Set<string>()
    for (const name of names) {
      const f = await this.read(name)
      if (f) files.set(name, f)
      for (let d = path.posix.dirname(name); d !== '.'; d = path.posix.dirname(d)) if (existsSync(path.join(this.s.folder, d))) dirs.add(d)
    }
    return { files, dirs, skipped: [], uncovered: [] }
  }

  private async read(name: string): Promise<Seen | null> {
    const full = path.join(this.s.folder, name)
    const stat = await fs.lstat(full, { bigint: true }).catch(() => null)
    if (!stat?.isFile()) return null
    if (stat.size > BigInt(this.limits.fileBytes)) return null
    // Change time cannot be set by ordinary programs, so an edit that keeps size and date is still noticed.
    const stamp = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`
    const old = this.seen.get(name)
    if (old?.stamp === stamp) return old
    return { hash: await this.blobs.put(await patiently(() => fs.readFile(full))), stamp }
  }

  private async walk(): Promise<Look> {
    const files = new Map<string, Seen>(), dirs = new Set<string>(), skipped: string[] = [], uncovered: string[] = [], names: string[] = []
    let bytes = 0
    const skip = (name: string, why: string) => { skipped.push(`${name} (${why})`); uncovered.push(name) }
    const visit = async (dir: string): Promise<void> => {
      const entries = await fs.readdir(path.join(this.s.folder, dir), { withFileTypes: true }).catch((e) => {
        if (!dir) throw e
        const known = [...this.seen].filter(([name]) => name.startsWith(`${dir}/`))
        if (!known.length) skip(dir, 'cannot be read')
        for (const [name, f] of known) files.set(name, f)
        for (const d of this.seenDirs) if (d.startsWith(`${dir}/`)) dirs.add(d)
        return []
      })
      for (const e of entries) {
        const name = dir ? `${dir}/${e.name}` : e.name
        if (e.isSymbolicLink()) skip(name, 'link')
        else if (e.isDirectory()) { if (SKIPPED_FOLDERS.includes(e.name.toLowerCase())) skipped.push(`${name}/`); else { dirs.add(name); await visit(name) } }
        else if (e.name.toLowerCase() === '.git') skipped.push(name)
        else if (e.isFile()) names.push(name)
        if (names.length > this.limits.files) throw new Error(`This folder has more than ${this.limits.files.toLocaleString('en-US')} files, so Zorqel cannot promise to undo changes. Choose a smaller folder inside it.`)
      }
    }
    await visit('')
    let next = 0
    await Promise.all(Array.from({ length: 16 }, async () => {
      while (next < names.length) {
        const name = names[next++]!
        try {
          const size = (await fs.lstat(path.join(this.s.folder, name))).size
          if (size > this.limits.fileBytes) { skip(name, 'too large'); continue }
          if ((bytes += size) > this.limits.bytes) throw new TooLarge()
          const f = await this.read(name)
          if (f) files.set(name, f)
        } catch (error) {
          if (error instanceof TooLarge || error instanceof StoreError) throw error
          // A file that is locked for a moment has not been deleted, so its last known version stays.
          const old = this.seen.get(name)
          if (old) files.set(name, old); else skip(name, 'cannot be read')
        }
      }
    }))
    return { files, dirs, skipped: skipped.sort(), uncovered }
  }
}

class TooLarge extends Error { constructor() { super('This folder holds more than 2 GB of files, so Zorqel cannot promise to undo changes. Choose a smaller folder inside it.') } }

/** Writes into the existing file, so its Windows permissions and attributes stay. */
async function overwrite(full: string, bytes: Buffer): Promise<void> {
  const stat = await fs.lstat(full).catch(() => null)
  if (!stat) return fs.writeFile(full, bytes)
  const readOnly = !(stat.mode & 0o200)
  if (readOnly) await fs.chmod(full, 0o666)
  try {
    const handle = await fs.open(full, 'r+')
    try { await handle.truncate(0); await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
  } finally { if (readOnly) await fs.chmod(full, 0o444) }
}
