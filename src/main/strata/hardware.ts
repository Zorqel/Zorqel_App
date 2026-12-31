import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { totalmem } from 'node:os'
import path from 'node:path'
import type { Level } from '../../shared/types'

export interface Card { name: string; vendor: 'amd' | 'nvidia' | 'other'; memory: number; driver: string }
export interface Hardware { cards: Card[]; memory: number; free: number }
export interface Verdict { level: Level; /** Somebody ran Zorqel with it on such a card. */ tested: boolean; reason: string; card: Card | null; use: { backend: string; variant: string } | null }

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

/** Changes nothing and needs no administrator rights. `folder` is where the engine will be, and may not exist yet. */
export async function readHardware(folder: string): Promise<Hardware> {
  const text = await new Promise<string>((resolve) => execFile(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), ['query', CLASS, '/s'], { windowsHide: true, timeout: 15_000, encoding: 'utf8', maxBuffer: 20_000_000 }, (_e, out) => resolve(String(out ?? ''))))
  return { cards: readCards(text), memory: totalmem(), free: await freeSpace(folder) }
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
export const amount = (bytes: number): string => `${Math.round(bytes / GB)} GB`

/** Which package of the engine a card needs. The lists come from Strata's signed list of packages for 0.2.47. */
function packageFor(card: Card): { backend: string; variant: string } | string {
  if (card.vendor === 'amd') return /\bRX (6[6-9]|7[4-9]|90)\d\d/i.test(card.name) ? { backend: 'hip', variant: '' } : `Strata has no engine for ${card.name}.`
  if (card.vendor !== 'nvidia') return `Zorqel cannot use Strata with ${card.name} yet.`
  const driver = nvidiaDriver(card.driver)
  if (/\b(RTX|GTX 16)/i.test(card.name) && driver >= 580.65) return { backend: 'cuda', variant: 'cuda13' }
  if (/\b(RTX|GTX 1[06])/i.test(card.name)) return driver >= 576.02 ? { backend: 'cuda', variant: 'cuda12' } : `The driver of ${card.name} is too old. Install version 580.65 or newer from NVIDIA.`
  return `Strata has no engine for ${card.name}.`
}

/** The only card that Zorqel's step 1 ran on. Everything else says "Not tested". */
const TESTED = /\bRX 7800 XT\b/i

/**
 * Says how the model will run. `model` is the size of its files. The disk is checked apart from this, because the model can go to another drive.
 * Only 16 GB of graphics memory with 32 GB of memory was measured. The other limits are careful estimates.
 */
export function judge(h: Hardware, model: number): Verdict {
  const cards = [...h.cards].sort((a, b) => b.memory - a.memory), fits = cards.map((card) => ({ card, use: packageFor(card) }))
  const best = fits.find((f) => typeof f.use !== 'string')
  if (!best) return { level: 'unsupported', tested: false, reason: fits.length ? String(fits[0]!.use) : 'Windows reports no graphics card.', card: cards[0] ?? null, use: null }
  const { card } = best, use = best.use as { backend: string; variant: string }, has = `${card.name} with ${amount(card.memory)}, and ${amount(h.memory)} of memory`
  // Windows keeps a part of the memory for itself, so 32 GB show as a little less.
  const tested = TESTED.test(card.name) && h.memory > 30 * GB, say = (level: Level, reason: string): Verdict => ({ level, tested, reason, card, use })
  if (card.memory < 7 * GB || h.memory + card.memory < model + 8 * GB) return say('too_big', `This PC has ${has}. That is not enough for this model.`)
  if (card.memory < 15 * GB || h.memory < 30 * GB) return say('slow', `This PC has ${has}. The model fits, but much of it stays outside of the graphics card.`)
  return say('well', `This PC has ${has}.`)
}
