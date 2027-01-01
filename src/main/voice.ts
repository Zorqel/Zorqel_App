import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import type { VoiceSize, VoiceState } from '../shared/types'
import type { FetchLike } from './providers/common'
import type { Helper } from './sandbox/sandbox'
import { download, type FileOffer } from './strata/download'

/** Whisper by OpenAI, in the form for sherpa-onnx. Fixed revisions, read on 2027-01-01. See docs/DECISIONS.md, D55. */
const at = (repo: string, revision: string, file: string, size: number, sha256: string): FileOffer => ({ name: file, url: `https://huggingface.co/${repo}/resolve/${revision}/${file}`, size, sha256 })
const TOKENS = 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126', BASE = ['csukuangfj/sherpa-onnx-whisper-base', 'bb53ee204431c90d314c1cc08d28d23e5b7927cc'] as const, SMALL = ['csukuangfj/sherpa-onnx-whisper-small', '8f3c18b358db4d1f2fc1eae49d75cd20989e4309'] as const
export const VOICES: Record<VoiceSize, FileOffer[]> = {
  base: [at(...BASE, 'base-encoder.int8.onnx', 29_120_534, '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11'), at(...BASE, 'base-decoder.int8.onnx', 130_672_026, '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d'), at(...BASE, 'base-tokens.txt', 816_730, TOKENS)],
  small: [at(...SMALL, 'small-encoder.int8.onnx', 112_442_483, '4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9'), at(...SMALL, 'small-decoder.int8.onnx', 262_226_114, 'acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee'), at(...SMALL, 'small-tokens.txt', 816_730, TOKENS)]
}
const SIZES = ['small', 'base'] as const, RATE = 16_000
/** The model hears at most 30 seconds at once. */
const LONGEST = 28 * RATE, QUIET = RATE / 5

/** Cuts a long recording where it is quietest, so no word is cut in half. */
export function pieces(sound: Int16Array): Int16Array[] {
  const out: Int16Array[] = []
  let from = 0
  while (sound.length - from > LONGEST) {
    let best = from + LONGEST, least = Infinity
    for (let i = from + LONGEST / 2; i + QUIET <= from + LONGEST; i += QUIET / 2) {
      let sum = 0
      for (let k = i; k < i + QUIET; k++) sum += Math.abs(sound[k]!)
      if (sum < least) { least = sum; best = i + QUIET / 2 }
    }
    out.push(sound.subarray(from, best))
    from = best
  }
  if (from < sound.length) out.push(sound.subarray(from))
  return out
}
/** Loudness of the loudest tenth of a second, from 0 to 1. In silence the model invents words. */
export function loudness(sound: Int16Array): number {
  let most = 0
  for (let i = 0; i < sound.length; i += 1600) { let sum = 0; const end = Math.min(sound.length, i + 1600); for (let k = i; k < end; k++) sum += (sound[k]! / 32768) ** 2; most = Math.max(most, Math.sqrt(sum / (end - i))) }
  return most
}
/** Notes such as [Music] or (silence) are no speech. */
const clean = (text: string): string => text.replace(/\[[^\]]*\]|\([^)]*\)|♪/g, ' ').replace(/\s+/g, ' ').trim()

/** Speech to text on this device. The recording is never written to the disk and never leaves the device. */
export class Voice {
  onChange: (state: VoiceState) => void = () => {}
  private work: AbortController | null = null
  private size: VoiceSize | null = null
  private done = 0
  private error = ''
  private helper: Helper | null = null
  private next = 0
  private waiting = new Map<number, { resolve: (text: string) => void; reject: (e: Error) => void }>()
  private idle: NodeJS.Timeout | null = null
  private started: Promise<void> | null = null

  constructor(private folder: string, private files: string, private launch: (file: string) => Helper, private fetch: FetchLike, private voices = VOICES, private idleMs = 120_000) {}

  private has(size: VoiceSize): boolean { return this.voices[size].every((f) => { try { return statSync(path.join(this.folder, f.name)).size === f.size } catch { return false } }) }
  private get installed(): VoiceSize | null { return SIZES.find((s) => this.has(s)) ?? null }
  state(): VoiceState {
    const sizes = Object.fromEntries(SIZES.map((s) => [s, this.voices[s].reduce((n, f) => n + f.size, 0)])) as Record<VoiceSize, number>
    return { installed: this.installed, getting: this.work && this.size, done: this.done, sizes, error: this.error }
  }

  async install(size: VoiceSize): Promise<void> {
    if (this.work) throw new Error('The model for speech is already being downloaded.')
    const work = (this.work = new AbortController())
    Object.assign(this, { size, done: 0, error: '' })
    this.onChange(this.state())
    try {
      mkdirSync(this.folder, { recursive: true })
      let before = 0
      for (const f of this.voices[size]) {
        await download(this.fetch, { ...f, name: 'The model for speech' }, path.join(this.folder, f.name), { signal: work.signal, onProgress: (n) => { this.done = before + n; this.onChange(this.state()) } })
        before += f.size
      }
      // Only one is kept, so the disk does not fill up.
      this.end()
      this.drop(SIZES.filter((s) => s !== size))
    } catch (e) { if (!work.signal.aborted) this.error = (e as Error).message } finally { this.work = null; this.onChange(this.state()) }
  }
  stop(): void { this.work?.abort() }
  private drop(sizes: readonly VoiceSize[]): void { for (const s of sizes) for (const f of this.voices[s]) for (const end of ['', '.part']) rmSync(path.join(this.folder, f.name + end), { force: true, maxRetries: 10, retryDelay: 100 }) }
  async remove(): Promise<void> { this.stop(); const over = this.end(); await over; this.drop(SIZES); this.onChange(this.state()) }

  /** 16-bit sound with one channel and 16,000 values per second. */
  async hear(data: Uint8Array): Promise<string> {
    const size = this.installed
    if (!size) throw new Error('The model for speech is not installed.')
    const sound = new Int16Array(data.slice().buffer, 0, Math.floor(data.byteLength / 2))
    if (sound.length < RATE / 4 || loudness(sound) < 0.004) throw new Error('Nothing was heard. Speak a little longer or closer, and check in Windows that the right microphone is chosen.')
    const [encoder, decoder, tokens] = this.voices[size].map((f) => path.join(this.folder, f.name)), texts: string[] = []
    for (const p of pieces(sound)) {
      if (loudness(p) < 0.004) continue
      texts.push(clean(await this.ask({ samples: new Uint8Array(p.buffer.slice(p.byteOffset, p.byteOffset + p.byteLength)), model: { encoder, decoder, tokens }, threads: Math.max(1, Math.min(4, availableParallelism() - 1)) })))
    }
    const text = texts.filter(Boolean).join(' ')
    if (!text) throw new Error('No words were recognised. Please try again.')
    return text
  }

  private ask(message: object): Promise<string> {
    if (this.idle) clearTimeout(this.idle)
    const id = ++this.next
    return new Promise<string>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.begin().then(() => this.helper?.send({ ...message, id }), reject)
    }).finally(() => { this.waiting.delete(id); if (!this.waiting.size) { if (this.idle) clearTimeout(this.idle); this.idle = setTimeout(() => void this.end(), this.idleMs); this.idle.unref() } })
  }
  private begin(): Promise<void> {
    return (this.started ??= new Promise((resolve, reject) => {
      const file = path.join(this.files, 'helper.mjs')
      if (!existsSync(file)) { this.started = null; reject(new Error('A part of the speech engine is missing. Please install Zorqel again.')); return }
      const helper = (this.helper = this.launch(file))
      helper.onMessage((m) => {
        if (m.type === 'ready') resolve()
        else if (m.type === 'text') this.waiting.get(m.id)?.resolve(String(m.text))
        else if (m.type === 'failed') this.waiting.get(m.id)?.reject(new Error(`The speech could not be read. ${String(m.message).slice(0, 300)}`))
      })
      helper.onExit(() => {
        if (this.helper === helper) { this.helper = null; this.started = null }
        const e = new Error('The speech engine closed unexpectedly. Please try again.')
        reject(e)
        for (const w of this.waiting.values()) w.reject(e)
      })
    }))
  }
  /** Gives the memory back. */
  private end(): Promise<void> {
    const { helper } = this
    if (!helper) return Promise.resolve()
    return new Promise((r) => { helper.onExit(() => r()); helper.kill() })
  }
  async dispose(): Promise<void> { this.stop(); if (this.idle) clearTimeout(this.idle); await this.end() }
}
