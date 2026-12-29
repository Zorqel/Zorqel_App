import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs'
import path from 'node:path'
import type { ToolId, ToolState } from '../../shared/types'
import type { FetchLike } from '../providers/common'
import { findTools } from '../sandbox/tools'

interface Offer { name: string; version: string; by: string; from: string; url: string; size: number; hash: ['sha256', string]; /** The part of the archive that is the tool. */ inner: string; /** The folder with the program, inside of it. */ bin: string; exe: string; about: string }
/** Official builds that only have to be unpacked. Versions and checksums were read from these sources on 2026-12-29. */
export const OFFERS: Record<ToolId, Offer> = {
  python: { name: 'Python', version: '3.13.17', by: 'Python Software Foundation', from: 'python.org', url: 'https://www.python.org/ftp/python/3.13.17/python-3.13.17-amd64.zip', size: 31_162_518, hash: ['sha256', 'b26ca4b4ee51e157836049934d2b8eabd55939be296f3130254251b6df96ec2f'], inner: '', bin: '', exe: 'python.exe', about: 'Runs Python programs and gets their packages.' },
  node: { name: 'Node.js', version: '26.15.1', by: 'OpenJS Foundation', from: 'nodejs.org', url: 'https://nodejs.org/dist/v26.15.1/node-v26.15.1-win-x64.zip', size: 41_382_715, hash: ['sha256', 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'], inner: 'node-v26.15.1-win-x64', bin: '', exe: 'node.exe', about: 'Runs JavaScript outside of the browser. npm, which gets packages, is included.' },
  git: { name: 'Git', version: '2.56.1.2', by: 'Git for Windows project', from: 'github.com', url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip', size: 52_686_313, hash: ['sha256', 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28'], inner: '', bin: 'cmd', exe: 'git.exe', about: 'Shows the history and changes of a project.' }
}
export const TOOL_IDS = Object.keys(OFFERS) as ToolId[]

/** Which of these tools a command uses. A path such as .venv\\Scripts\\python brings its own. */
export function toolsIn(command: string): ToolId[] {
  const bare = command.replace(/'[^']*'|"[^"]*"/g, ' x '), uses = (names: string) => new RegExp(`(?:^|[;|&({\\n]|\\b(?:cmd|cmd\\.exe)\\s+/c)\\s*(?:&\\s*)?(?:${names})(?:\\.exe|\\.cmd)?(?=\\s|$|[;|&)])`, 'i').test(bare)
  return [...(uses('python3?|pip3?') ? ['python' as const] : []), ...(uses('node|npm|npx') ? ['node' as const] : []), ...(uses('git') ? ['git' as const] : [])]
}

class Refused extends Error {}

/** Tools that Zorqel got for the user. They live in Zorqel's own folder: no installer, no administrator rights, no change of PATH. */
export class Toolbox {
  private busy = new Map<ToolId, Promise<void>>()
  onProgress: (id: ToolId, done: number, total: number) => void = () => {}
  /** Before it goes on after a lost connection. */
  pause = 2000

  constructor(private folder: string, private fetch: FetchLike, private offers: Record<ToolId, Offer> = OFFERS, private own: () => string = () => process.env.PATH ?? '') {
    // What an interrupted download left behind.
    if (existsSync(folder)) for (const d of readdirSync(folder)) if (d.startsWith('part-')) rmSync(path.join(folder, d), { recursive: true, force: true, maxRetries: 3 })
  }

  private home(id: ToolId): string { return path.join(this.folder, `${id}-${this.offers[id].version}`) }
  private mine(id: ToolId): string | null { const at = path.join(this.home(id), this.offers[id].bin); return existsSync(path.join(at, this.offers[id].exe)) ? at : null }
  /** For the PATH of the sandbox. What the user installed comes first. */
  paths(): string[] { return TOOL_IDS.flatMap((id) => { const at = this.mine(id); return at ? [at] : [] }) }
  has(id: ToolId): boolean { return this.where(id) !== 'none' }
  private where(id: ToolId): ToolState['where'] { const { exe } = this.offers[id]; return findTools(this.own()).path.some((f) => existsSync(path.join(f, exe))) ? 'pc' : this.mine(id) ? 'zorqel' : 'none' }
  list(): ToolState[] { return TOOL_IDS.map((id) => { const { name, version, by, from, size, about } = this.offers[id]; return { id, name, version, by, from, size, about, where: this.where(id), busy: this.busy.has(id) } }) }

  get(id: ToolId, signal?: AbortSignal): Promise<void> {
    const running = this.busy.get(id)
    if (running) return running
    const work = this.install(id, signal).finally(() => this.busy.delete(id))
    this.busy.set(id, work)
    return work
  }

  private async install(id: ToolId, signal?: AbortSignal): Promise<void> {
    if (this.mine(id)) return
    const o = this.offers[id], part = path.join(this.folder, `part-${id}-${Date.now()}`), zip = path.join(part, 'file.zip'), out = path.join(part, 'out')
    mkdirSync(out, { recursive: true })
    try {
      const hash = createHash(o.hash[0]), file = openSync(zip, 'wx')
      let done = 0, told = 0
      try {
        for (let tries = 1; done < o.size; tries++) {
          try {
            const r = await this.fetch(o.url, { signal: signal ?? null, ...(done ? { headers: { range: `bytes=${done}-` } } : {}) })
            if (!r.ok || !r.body) throw new Refused(`${o.from} answered with ${r.status}.`)
            // A server that starts from the beginning again would make the file wrong.
            if (done && r.status !== 206) throw new Refused('The connection was lost, and the site cannot continue a download. Please try again.')
            for await (const piece of r.body as unknown as AsyncIterable<Uint8Array>) {
              if ((done += piece.length) > o.size) throw new Refused('The file is larger than the official one.')
              hash.update(piece)
              writeSync(file, piece)
              tries = 1
              if (Date.now() - told > 200) { told = Date.now(); this.onProgress(id, done, o.size) }
            }
            if (done < o.size) throw new Error('The connection was lost.')
          } catch (e) {
            if (e instanceof Refused || signal?.aborted || tries >= 5) throw e
            // Slow and shaky connections are normal. It goes on where it stopped.
            await new Promise((r) => setTimeout(r, this.pause * tries))
          }
        }
      } finally { closeSync(file) }
      // Nothing of the file is used before this.
      if (hash.digest('hex') !== o.hash[1]) throw new Error(`The file is not the official ${o.name} ${o.version}, so it was deleted.`)
      this.onProgress(id, o.size, o.size)
      await new Promise<void>((resolve, reject) => execFile(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', out], { windowsHide: true, timeout: 300_000 }, (e) => (e ? reject(new Error(`${o.name} could not be unpacked.`)) : resolve())))
      const from = path.join(out, o.inner)
      if (!existsSync(path.join(from, o.bin, o.exe))) throw new Error(`${o.name} is not complete.`)
      rmSync(this.home(id), { recursive: true, force: true, maxRetries: 3 })
      renameSync(from, this.home(id))
    } catch (e) { throw signal?.aborted ? new Error('Stopped.') : new Error(`${o.name} was not added. ${(e as Error).message}`) } finally { rmSync(part, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
  }

  /** Only what Zorqel added itself. */
  remove(id: ToolId): void { rmSync(this.home(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
}
