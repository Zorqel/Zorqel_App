import { createHash } from 'node:crypto'
import { closeSync, createReadStream, existsSync, ftruncateSync, openSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import type { FetchLike } from '../providers/common'

export interface FileOffer { name: string; url: string; size: number; sha256: string }
export interface DownloadOptions { signal?: AbortSignal; onProgress?: (done: number) => void; /** Before it goes on after a lost connection. */ pause?: number }

class Refused extends Error {}
const full = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOSPC'

export async function hashOf(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const piece of createReadStream(file, { highWaterMark: 1 << 20, ...(signal ? { signal } : {}) })) hash.update(piece as Buffer)
  return hash.digest('hex')
}

/**
 * Gets one large file. What has arrived stays on the disk, so a stopped download goes on later, also after Zorqel was closed.
 * The file gets its real name only after its checksum was right.
 */
export async function download(fetch: FetchLike, offer: FileOffer, target: string, { signal, onProgress = () => {}, pause = 2000 }: DownloadOptions = {}): Promise<void> {
  if (existsSync(target)) {
    if (statSync(target).size === offer.size && (await hashOf(target, signal)) === offer.sha256) { onProgress(offer.size); return }
    rmSync(target, { force: true })
  }
  const part = `${target}.part`
  if (existsSync(part) && statSync(part).size > offer.size) rmSync(part)
  let hash = createHash('sha256'), done = 0, told = 0
  if (existsSync(part)) for await (const piece of createReadStream(part, { highWaterMark: 1 << 20 })) { hash.update(piece as Buffer); done += (piece as Buffer).length }
  const file = openSync(part, 'a')
  try {
    for (let tries = 1; done < offer.size; tries++) {
      try {
        signal?.throwIfAborted()
        const r = await fetch(offer.url, { signal: signal ?? null, ...(done ? { headers: { range: `bytes=${done}-` } } : {}) })
        if (!r.ok || !r.body) throw r.status >= 500 ? new Error(`The server answered with ${r.status}.`) : new Refused(`The server answered with ${r.status}.`)
        // The server starts from the beginning, so this does as well.
        if (done && r.status !== 206) { ftruncateSync(file, 0); hash = createHash('sha256'); done = 0 }
        for await (const piece of r.body as unknown as AsyncIterable<Uint8Array>) {
          if (done + piece.length > offer.size) throw new Refused('The file is larger than the official one.')
          writeSync(file, piece)
          hash.update(piece)
          done += piece.length
          tries = 1
          if (Date.now() - told > 200) { told = Date.now(); onProgress(done) }
        }
        if (done < offer.size) throw new Error('The connection was lost.')
      } catch (e) {
        if (signal?.aborted) throw new Error('Stopped.')
        if (full(e)) throw new Error(`There is not enough space on the disk for ${offer.name}. Make some room and try again. It goes on where it stopped.`)
        if (e instanceof Refused || tries >= 5) throw new Error(`${offer.name} could not be downloaded. ${(e as Error).message} Try again. It goes on where it stopped.`)
        await new Promise((r) => setTimeout(r, pause * tries))
      }
    }
  } finally { closeSync(file) }
  if (hash.digest('hex') !== offer.sha256) { rmSync(part, { force: true }); throw new Error(`${offer.name} is not the official file, so it was deleted.`) }
  renameSync(part, target)
  onProgress(offer.size)
}
