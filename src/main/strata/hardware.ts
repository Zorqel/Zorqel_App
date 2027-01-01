import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import path from 'node:path'
import type { Level } from '../../shared/types'
import type { Engine, ModelOffer } from './catalog'

export interface Card { name: string; vendor: 'amd' | 'nvidia' | 'other'; memory: number; driver: string }
export interface Processor { name: string; /** Null when Windows did not say. */ avx2: boolean | null }
export interface Hardware { cards: Card[]; processor: Processor; memory: number; free: number }
export interface Verdict { level: Level; /** Somebody ran Zorqel with it on such a card. */ tested: boolean; reason: string; /** It may run, but the user should know this. */ note: string | null; card: Card | null; use: { backend: string; variant: string } | null }

const GB = 1024 ** 3, CLASS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'

/** Windows' own list of graphics cards. The usual question to Windows (WMI) reports 4 GB at most. */
export function readCards(text: string): Card[] {
  return text.split(/\r?\n(?=HKEY_LOCAL_MACHINE)/).flatMap((block) => {
    const value = (name: string) => new RegExp(`^\\s+${name.replace('.', '\\.')}\\s+REG_\\w+\\s+(.*?)\\s*$`, 'm').exec(block)?.[1] ?? ''
    const name = value('DriverDesc'), id = value('MatchingDeviceId')
    if (!/^HKEY_LOCAL_MACHINE\S*\\\d{4}\s*$/m.test(block) || !name) return []
    return [{ name, vendor: /VEN_1002/i.test(id) ? 'amd' as const : /VEN_10DE/i.test(id) ? 'nvidia' as const : 'other' as const, memory: Number(value('HardwareInformation.qwMemorySize')) || 0, driver: value('DriverVersion') }]
  })
}

/** Three answers of Windows: does it know SSE4.2, AVX and AVX2? A Windows that says no to all of them is too old for the question. */
export function readAvx2(text: string): boolean | null {
  const m = /^(True|False) (True|False) (True|False)\s*$/m.exec(text)
  return !m ? null : m[3] === 'True' ? true : m[1] === 'True' ? false : null
}
/** The call is described in memory, so Windows starts no compiler and writes no files. */
const ASK = `$t = [AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName 'Z'), 'Run').DefineDynamicModule('Z').DefineType('K', 'Public'); $m = $t.DefinePInvokeMethod('IsProcessorFeaturePresent', 'kernel32.dll', 'Public,Static,PinvokeImpl', 'Standard', [bool], [Type[]]@([uint32]), 'Winapi', 'Unicode'); $m.SetImplementationFlags('PreserveSig'); $k = $t.CreateType(); "$($k::IsProcessorFeaturePresent(38)) $($k::IsProcessorFeaturePresent(39)) $($k::IsProcessorFeaturePresent(40))"`
let processor: Promise<Processor> | null = null
/** Asked once, because it does not change while Zorqel runs. */
const readProcessor = (): Promise<Processor> => (processor ??= new Promise((resolve) => execFile(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ASK], { windowsHide: true, timeout: 20_000, encoding: 'utf8' }, (_e, out) => resolve({ name: cpus()[0]?.model.trim() || 'the processor', avx2: readAvx2(String(out ?? '')) }))))

/** Changes nothing and needs no administrator rights. `folder` is where the engine will be, and may not exist yet. */
export async function readHardware(folder: string): Promise<Hardware> {
  const asked = readProcessor(), text = await new Promise<string>((resolve) => execFile(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), ['query', CLASS, '/s'], { windowsHide: true, timeout: 15_000, encoding: 'utf8', maxBuffer: 20_000_000 }, (_e, out) => resolve(String(out ?? ''))))
  return { cards: readCards(text), processor: await asked, memory: totalmem(), free: await freeSpace(folder) }
}

/** The folder may not exist yet. */
export async function freeSpace(folder: string): Promise<number> {
  let at = path.resolve(folder)
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at)
  const disk = await statfs(at)
  return disk.bavail * disk.bsize
}

/** NVIDIA's own number of a driver, from the one that Windows shows: 32.0.15.8088 is 580.88. */
export const nvidiaDriver = (windows: string): number => Number(windows.replace(/\D/g, '').slice(-5)) / 100
/**
 * What the engine's own program says about the graphics cards. False only when it clearly says that none can be used.
 * Its lines: "device 0: name", then "arch gfx1101, 15.9 GiB, wave32", and "cannot run: why" for a card it has no code for.
 */
export function cardWorks(text: string): boolean | null {
  if (/^\(no GPU device\)\s*$/m.test(text)) return false
  const cards = text.split(/^(?=device \d+:)/m).filter((b) => /^device \d+:/.test(b))
  if (!cards.length) return null
  return cards.some((b) => !/^\s+cannot run:/m.test(b) && !b.includes('cannot describe it'))
}
export const amount = (bytes: number): string => `${Math.round(bytes / GB)} GB`

/** Which package of the engine a card needs. The lists come from Strata's signed list of packages for 0.2.47. */
function packageFor(card: Card, engine: Engine): { backend: string; variant: string } | string {
  if (/basic display/i.test(card.name)) return 'Windows runs the graphics card with its own basic driver. Install the driver from the maker of the card, and look here again.'
  if (card.vendor === 'amd') return /\bRX (6[6-9]|7[4-9]|90)\d\d/i.test(card.name) ? { backend: 'hip', variant: engine !== 'inkling2' ? '' : /\bRX 6/i.test(card.name) ? 'rdna2' : /\bRX 7/i.test(card.name) ? 'rdna3' : 'rx9070' } : `Strata has no engine for ${card.name}.`
  if (card.vendor !== 'nvidia') return `Zorqel cannot use Strata with ${card.name} yet.`
  const driver = nvidiaDriver(card.driver)
  if (/\b(RTX|GTX 16)/i.test(card.name) && driver >= 580.65) return { backend: 'cuda', variant: 'cuda13' }
  if (/\b(RTX|GTX 1[06])/i.test(card.name)) return driver >= 576.02 ? { backend: 'cuda', variant: 'cuda12' } : `The driver of ${card.name} is too old. Install version 580.65 or newer from NVIDIA.`
  return `Strata has no engine for ${card.name}.`
}

/** The AMD driver of step 1. Strata names no oldest one for AMD, so an older one is only a warning. */
const AMD_TESTED = '32.0.32031.5009'
/** Compares versions such as 32.0.32031.5009 number by number. */
export function older(a: string, b: string): boolean {
  const x = a.split('.').map(Number), y = b.split('.').map(Number), i = y.findIndex((n, at) => (x[at] ?? 0) !== n)
  return i >= 0 && (x[i] ?? 0) < y[i]!
}
function noteFor(card: Card, processor: Processor): string | null {
  const notes: string[] = []
  if (card.vendor === 'amd' && !/^\d+(\.\d+){3}$/.test(card.driver)) notes.push('Windows does not say which AMD driver is installed. If the model does not start, get the newest one from AMD.')
  else if (card.vendor === 'amd' && older(card.driver, AMD_TESTED)) notes.push(`The AMD driver ${card.driver} is older than the one that was tested (${AMD_TESTED}). It may work. If the model does not start, get the newest one from AMD.`)
  if (processor.avx2 === null) notes.push('Windows does not say whether the processor has AVX2. The engine needs it, and does not start without it.')
  return notes.join(' ') || null
}

/**
 * Says how a version of a model will run on this device, whichever it is. The disk is checked apart from this, because the model can go to another drive.
 * An estimate from sizes. well: all of it is on the graphics card. slow: it shares graphics memory and memory. too_big: both together are not enough.
 */
export function judge(h: Hardware, m: Pick<ModelOffer, 'memory' | 'engine' | 'ran' | 'fit' | 'spare'>): Verdict {
  const cards = [...h.cards].sort((a, b) => b.memory - a.memory), fits = cards.map((card) => ({ card, use: packageFor(card, m.engine) }))
  const best = fits.find((f) => typeof f.use !== 'string')
  if (!best) return { level: 'unsupported', tested: false, reason: fits.length ? String(fits[0]!.use) : 'Windows reports no graphics card.', note: null, card: cards[0] ?? null, use: null }
  if (h.processor.avx2 === false) return { level: 'unsupported', tested: false, reason: `The processor is too old (${h.processor.name}). The engine needs one with AVX2. Intel Core has it since about 2013, and AMD Ryzen always.`, note: null, card: best.card, use: null }
  const { card } = best, note = noteFor(card, h.processor), use = best.use as { backend: string; variant: string }, has = `This device has ${card.name} with ${amount(card.memory)}, and ${amount(h.memory)} of memory.`
  const tested = m.ran.some((name) => new RegExp(`\\b${name}\\b`, 'i').test(card.name)), say = (level: Level, why: string): Verdict => ({ level, tested, reason: `${has} ${why}`, note, card, use }), needs = `This version needs about ${amount(m.memory)} for the model alone.`
  // Room on the card for the conversation, the extra parts and Windows.
  if (m.memory + (m.fit === 'dense' ? 4 : 3) * GB <= card.memory) return say('well', 'All of it fits on the graphics card.')
  if (card.memory < 5.5 * GB || h.memory + card.memory < m.memory + (m.spare ?? 8) * GB || (m.fit === 'copy' && h.memory < m.memory + 8 * GB)) return say('too_big', `${needs} That does not fit.`)
  return say('slow', m.fit === 'dense' ? `${needs} A part of it goes into the normal memory, which makes this kind of model much slower.` : `${needs} It shares graphics memory and normal memory, so it is slower than one that fits on the card.`)
}

/**
 * The version to recommend: one that ran on such a card, then the largest that fits on the card. Otherwise the largest that shares with
 * at least 4 GB left over, and then the smallest that runs at all. Larger versions are more exact.
 */
export function recommend<T extends { level: Level; tested: boolean; bytes: number; roomy: boolean }>(versions: T[]): T | null {
  const large = (list: T[]) => [...list].sort((a, b) => b.bytes - a.bytes)[0], runs = versions.filter((v) => v.level === 'well' || v.level === 'slow'), shares = runs.filter((v) => v.level === 'slow')
  return large(runs.filter((v) => v.tested)) ?? large(runs.filter((v) => v.level === 'well')) ?? large(shares.filter((v) => v.roomy)) ?? shares.sort((a, b) => a.bytes - b.bytes)[0] ?? null
}
/** Some memory is left over next to a model that shares it. */
export const roomy = (h: Hardware, m: Pick<ModelOffer, 'memory' | 'fit' | 'spare'>): boolean => {
  const card = Math.max(0, ...h.cards.map((c) => c.memory))
  return h.memory + card >= m.memory + ((m.spare ?? 8) + 4) * GB && (m.fit !== 'copy' || h.memory >= m.memory + 10 * GB)
}
