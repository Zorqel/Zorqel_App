import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { nodeHelper } from '../src/main/sandbox/launch'
import type { Helper } from '../src/main/sandbox/sandbox'
import { loudness, pieces, Voice, VOICES } from '../src/main/voice'

const dir = mkdtempSync(path.join(tmpdir(), 'zv-'))
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
const RATE = 16_000
const tone = (seconds: number, loud = 8000) => Int16Array.from({ length: Math.round(seconds * RATE) }, (_x, i) => Math.round(Math.sin(i / 10) * loud))
const bytes = (s: Int16Array) => new Uint8Array(s.buffer.slice(s.byteOffset, s.byteOffset + s.byteLength))

describe('a recording', () => {
  it('is cut where it is quiet, and nothing is lost', () => {
    const sound = tone(70)
    sound.fill(0, 20 * RATE, 21 * RATE)
    sound.fill(0, 45 * RATE, 46 * RATE)
    const parts = pieces(sound)
    expect(parts.reduce((n, p) => n + p.length, 0)).toBe(sound.length)
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(28 * RATE)
    expect(parts[0]!.length / RATE).toBeGreaterThan(20)
    expect(parts[0]!.length / RATE).toBeLessThan(21)
    expect(pieces(tone(10)).length).toBe(1)
  })
  it('counts as silence only when nothing in it is loud', () => {
    const word = new Int16Array(5 * RATE)
    word.set(tone(0.3), 2 * RATE)
    expect([loudness(new Int16Array(RATE)), loudness(word) > 0.1]).toEqual([0, true])
  })
})

/** Stands in for the engine: says how many seconds it heard. */
function fake() {
  const seen = { starts: 0, kills: 0, mode: 'ok' as 'ok' | 'crash' | 'noise' }
  const launch = (): Helper => {
    seen.starts++
    let hear: (m: any) => void = () => {}
    const exits: (() => void)[] = [], end = () => { for (const e of exits.splice(0)) e() }
    return {
      onMessage: (l) => { hear = l; setTimeout(() => l({ type: 'ready' }), 5) }, onExit: (l) => void exits.push(l), kill: () => { seen.kills++; setTimeout(end, 2) },
      send: (m: any) => setTimeout(() => (seen.mode === 'crash' ? end() : hear({ type: 'text', id: m.id, text: seen.mode === 'noise' ? ' [BLANK_AUDIO] (music) ' : ` part ${Math.round(m.samples.byteLength / 2 / RATE)}s ` })), 5)
    }
  }
  return { seen, launch }
}
const body = Buffer.from('a small model'), offer = (name: string) => ({ name, url: `https://huggingface.co/x/${name}`, size: body.length, sha256: createHash('sha256').update(body).digest('hex') })
const SMALL = { small: ['s1', 's2', 's3'].map(offer), base: ['b1', 'b2', 'b3'].map(offer) }
const web = (answer: () => Response) => (async () => answer()) as any

describe('voice input', () => {
  const files = path.resolve('voice')
  it('gets one model, replaces it by the other, and writes no recording', async () => {
    const at = path.join(dir, 'one'), { seen, launch } = fake(), v = new Voice(at, files, launch, web(() => new Response(body)), SMALL, 30)
    await expect(v.hear(bytes(tone(1)))).rejects.toThrow('not installed')
    await v.install('base')
    expect([v.state().installed, v.state().getting, v.state().error]).toEqual(['base', null, ''])
    await v.install('small')
    expect([v.state().installed, readdirSync(at).sort()]).toEqual(['small', ['s1', 's2', 's3']])
    expect(await v.hear(bytes(tone(60)))).toMatch(/^part \d+s part \d+s part \d+s$/)
    expect([seen.starts, readdirSync(at).sort()]).toEqual([1, ['s1', 's2', 's3']])
    await new Promise((r) => setTimeout(r, 120))
    expect(seen.kills, 'it gives the memory back').toBe(1)
    await v.remove()
    expect([v.state().installed, readdirSync(at)]).toEqual([null, []])
  })
  it('says what is wrong: silence, no words, a crash, a wrong file', async () => {
    const { seen, launch } = fake(), v = new Voice(path.join(dir, 'two'), files, launch, web(() => new Response(body)), SMALL)
    await v.install('small')
    await expect(v.hear(bytes(new Int16Array(3 * RATE)))).rejects.toThrow('Nothing was heard')
    expect(seen.starts, 'the engine is not even started').toBe(0)
    seen.mode = 'noise'
    await expect(v.hear(bytes(tone(2)))).rejects.toThrow('No words were recognised')
    seen.mode = 'crash'
    await expect(v.hear(bytes(tone(2)))).rejects.toThrow('closed unexpectedly')
    seen.mode = 'ok'
    expect(await v.hear(bytes(tone(2))), 'it starts again').toBe('part 2s')
    await v.dispose()
    const wrong = new Voice(path.join(dir, 'three'), files, launch, web(() => new Response(Buffer.from('a wrong model'))), SMALL)
    await wrong.install('small')
    expect([wrong.state().installed, wrong.state().error]).toEqual([null, expect.stringContaining('is not the official file')])
  })
  it('names fixed files of two sizes', () => {
    for (const f of Object.values(VOICES).flat()) { expect(f.url).toMatch(/^https:\/\/huggingface\.co\/csukuangfj\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w.-]+$/); expect(f.sha256).toMatch(/^[0-9a-f]{64}$/) }
  })
})

// With the real engine and model: ZORQEL_VOICE=<folder with a model, and en.wav, fr.wav and long.wav>
const real = process.env.ZORQEL_VOICE
it.skipIf(!real || !existsSync('vendor/voice/helper.mjs'))('understands real speech in two languages, also a long dictation', async () => {
  const wav = (n: string) => { const b = readFileSync(path.join(real!, n)), i = b.indexOf('data') + 8; return new Int16Array(b.buffer.slice(b.byteOffset + i, b.byteOffset + i + 2 * Math.floor((b.length - i) / 2))) }
  const v = new Voice(real!, path.resolve('vendor/voice'), nodeHelper, fetch as any), en = wav('en.wav'), fr = wav('fr.wav')
  expect(await v.hear(bytes(en))).toBe('Please write a small snake game in Python, with a score at the top, and add tests for the movement.')
  expect(await v.hear(bytes(fr))).toContain('Ajoute un bouton rouge en haut de la page')
  const long = await v.hear(bytes(wav('long.wav')))
  // From every part of 45 seconds.
  for (const words of ['web page for my bakery', 'opening hours', 'phone number at the top right', 'larger picture should open', 'any external library', 'from the train station', 'put the page on the internet']) expect(long).toContain(words)
  await v.dispose()
}, 120_000)
