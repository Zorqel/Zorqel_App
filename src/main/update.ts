import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { UpdateState } from '../shared/types'
import type { Db } from './db'
import type { FetchLike } from './providers/common'

const REPO = 'Zorqel/Zorqel_App', DAY = 86_400_000, MAX = 1_000_000_000
export const FEED = { latest: `https://api.github.com/repos/${REPO}/releases/latest`, files: `https://github.com/${REPO}/releases/download/`, page: `https://github.com/${REPO}/releases/tag/` }
const RELEASE = z.object({ tag_name: z.string().max(60), draft: z.boolean(), body: z.string().nullish(), assets: z.array(z.object({ name: z.string(), size: z.number().int(), digest: z.string().nullish(), browser_download_url: z.string() })).max(200) })

/** Numbers to compare, or null. A finished version is newer than its betas. */
export function versionOf(text: string): number[] | null {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-(alpha|beta|rc)(?:[.-]?(\d{1,6}))?)?$/i.exec(text.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? ['alpha', 'beta', 'rc'].indexOf(m[4].toLowerCase()) : 9, Number(m[5] ?? 0)] : null
}
export function isNewer(a: string, b: string): boolean {
  const x = versionOf(a), y = versionOf(b)
  if (!x || !y) return false
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! > y[i]!
  return false
}

/**
 * Looks for a new version on GitHub and gets it when the user says so. Nothing is ever installed without a click.
 * The checksum comes from GitHub too, so it protects against a broken or changed download, and not against somebody who controls the repository.
 */
export class Updater {
  private found: { version: string; size: number; notes: string; url: string; hash: string } | null = null
  private progress: number | null = null
  private file: string | null = null
  private error = ''
  private work: Promise<void> | null = null
  private timer: NodeJS.Timeout | null = null
  /** Started as the very last thing, when everything of Zorqel is closed. */
  waiting: string | null = null
  onChange: (state: UpdateState) => void = () => {}

  constructor(private db: Db, private version: string, private folder: string, private fetch: FetchLike, private feed = FEED, private run: (file: string) => void = startInstaller) {
    // Of an update that is done, or was not finished.
    try { rmSync(folder, { recursive: true, force: true, maxRetries: 3 }) } catch { /* The next start tries again. */ }
  }

  private saved(): { auto: boolean; at: number } { const r = this.db.get("SELECT value FROM settings WHERE key = 'update'"); return { auto: true, at: 0, ...(r ? JSON.parse(r.value) : {}) } }
  private save(part: Partial<{ auto: boolean; at: number }>): void { this.db.run("INSERT OR REPLACE INTO settings VALUES ('update', ?)", JSON.stringify({ ...this.saved(), ...part })) }
  state(): UpdateState {
    const f = this.found
    return { current: this.version, auto: this.saved().auto, checkedAt: this.saved().at || null, found: f && { version: f.version, size: f.size, notes: f.notes, page: this.feed.page + `v${f.version}` }, progress: this.progress, ready: !!this.file, error: this.error }
  }
  private closed = false
  private tell(): void { if (!this.closed) this.onChange(this.state()) }

  setAuto(auto: boolean): void { this.save({ auto }); this.tell() }
  /** Once after the start and then once a day, when the user did not turn it off. */
  watch(first = 8000): void {
    const look = () => { this.timer = setTimeout(look, DAY); this.timer.unref(); if (this.saved().auto && !this.found) void this.check().catch(() => { this.error = ''; this.tell() }) }
    this.timer = setTimeout(look, first)
    this.timer.unref()
  }
  dispose(): void { this.closed = true; if (this.timer) clearTimeout(this.timer) }

  async check(): Promise<UpdateState> {
    let res: Response
    // GitHub sees the address of this device, as any web site does. Nothing else is sent.
    try { res = await this.fetch(this.feed.latest, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Zorqel' }, signal: AbortSignal.timeout(20_000) }) } catch { throw new Error('GitHub could not be reached. Try again later.') }
    if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? 'GitHub allows only some requests per hour. Try again later.' : `GitHub answered with an error (${res.status}).`)
    const r = RELEASE.safeParse(await res.json().catch(() => null))
    if (this.closed) throw new Error('Zorqel is closing.')
    if (!r.success) throw new Error('The answer of GitHub could not be read.')
    this.save({ at: Date.now() })
    this.error = ''
    const version = r.data.tag_name.replace(/^v/i, '')
    if (!r.data.draft && isNewer(version, this.version) && version !== this.found?.version) {
      const name = `Zorqel-Setup-${version}.exe`, a = r.data.assets.find((x) => x.name === name), hash = /^sha256:([0-9a-f]{64})$/i.exec(a?.digest ?? '')?.[1]?.toLowerCase()
      if (!a || !hash || a.size < 1 || a.size > MAX || a.browser_download_url !== `${this.feed.files}v${version}/${name}`) throw new Error(`There is a new version, ${version}, but its installer could not be checked. Get it from the project page on GitHub.`)
      this.found = { version, size: a.size, notes: (r.data.body ?? '').replace(/\r/g, '').slice(0, 8000), url: a.browser_download_url, hash }
      this.file = null
    }
    this.tell()
    return this.state()
  }

  download(): Promise<void> {
    if (this.file) return Promise.resolve()
    return (this.work ??= this.get().catch((e: Error) => { this.error = e.message; throw e }).finally(() => { this.work = null; this.progress = null; this.tell() }))
  }
  private async get(): Promise<void> {
    const f = this.found
    if (!f) throw new Error('There is no new version.')
    this.error = ''
    this.progress = 0
    this.tell()
    mkdirSync(this.folder, { recursive: true })
    const part = path.join(this.folder, 'part'), hash = createHash('sha256')
    rmSync(part, { force: true })
    let res: Response
    try { res = await this.fetch(f.url, { headers: { 'user-agent': 'Zorqel' } }) } catch { throw new Error('The download did not start. Check your internet connection.') }
    if (!res.ok || !res.body) throw new Error(`The download did not start (${res.status}).`)
    const out = openSync(part, 'wx')
    let done = 0, told = 0
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        done += chunk.length
        if (done > f.size) throw new Error('The download is larger than it should be, so it was deleted.')
        writeSync(out, chunk)
        hash.update(chunk)
        if (Date.now() - told > 300) { told = Date.now(); this.progress = done / f.size; this.tell() }
      }
    } catch (e) { closeSync(out); rmSync(part, { force: true }); throw (e as Error).message.startsWith('The download') ? e : new Error('The connection was lost during the download. Try again.') }
    closeSync(out)
    if (done !== f.size || hash.digest('hex') !== f.hash) { rmSync(part, { force: true }); throw new Error('The downloaded file is not the one that was published, so it was deleted.') }
    const file = path.join(this.folder, `Zorqel-Setup-${f.version}.exe`)
    renameSync(part, file)
    this.file = file
  }

  /** Checks the file once more. Zorqel then closes, and the installer starts after that. */
  async prepare(): Promise<void> {
    const { file, found } = this
    if (!file || !found || !existsSync(file)) { this.file = null; throw new Error('Download the new version first.') }
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
    if (hash.digest('hex') !== found.hash) { rmSync(file, { force: true }); this.file = null; this.tell(); throw new Error('The installer was changed after the download, so it was deleted.') }
    this.waiting = file
  }
  finish(): void { if (this.waiting) this.run(this.waiting) }
}

/** Installs over the present version without questions, keeps all data, and opens Zorqel again. No administrator rights. */
function startInstaller(file: string): void { spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref() }
