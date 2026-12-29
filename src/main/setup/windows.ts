import { execFile } from 'node:child_process'
import path from 'node:path'

export interface WindowsInfo { build: number; revision: number; edition: string; release: string; arch: string }

const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
const run = (exe: string, args: string[], ms = 15_000) => new Promise<string>((resolve) => execFile(path.join(system, exe), args, { windowsHide: true, timeout: ms, encoding: 'utf8' }, (_e, out) => resolve(String(out ?? ''))))

/** Reads the exact version, with the number of the last monthly update. No administrator rights are needed. */
export async function readWindows(): Promise<WindowsInfo | null> {
  const out = await run('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion']), value = (name: string) => new RegExp(`^\\s+${name}\\s+REG_\\w+\\s+(.*?)\\s*$`, 'm').exec(out)?.[1] ?? ''
  const build = Number(value('CurrentBuildNumber'))
  return build ? { build, revision: Number(value('UBR')) || 0, edition: value('EditionID'), release: value('DisplayVersion'), arch: process.env.PROCESSOR_ARCHITEW6432 ?? process.env.PROCESSOR_ARCHITECTURE ?? process.arch } : null
}

/** The first update of each Windows version with the sandbox. Source: Microsoft's MXC documentation, os-version-support.md, read on 2026-12-29. */
const FIRST: Record<number, number> = { 26100: 9278, 26200: 9278, 26300: 9550, 28000: 2804 }
export interface Verdict { state: 'ready' | 'action' | 'unsupported' | 'unknown'; text: string }
/** What the version number says. The real test decides, so an unknown version is no reason to give up. */
export function judgeWindows(w: WindowsInfo | null): Verdict {
  if (!w) return { state: 'unknown', text: 'Zorqel could not read the Windows version. The test below decides.' }
  const name = `Windows ${w.build >= 22000 ? '11' : '10 or older'}${w.release ? ` ${w.release}` : ''}, build ${w.build}.${w.revision}`
  if (!/^(AMD64|x64)$/i.test(w.arch)) return { state: 'unsupported', text: `${name}, on a ${w.arch} processor. The sandbox needs a 64-bit Intel or AMD processor.` }
  if (w.build < 22000) return { state: 'unsupported', text: `${name}. The sandbox needs Windows 11, version 24H2 or newer.` }
  if (w.build < 26100) return { state: 'action', text: `${name}. The sandbox needs version 24H2 or newer. Windows Update offers it when this PC can run it.` }
  const first = FIRST[w.build]
  if (first === undefined) return { state: 'unknown', text: `${name}. Zorqel does not know this version yet. The test below decides.` }
  return w.revision >= first ? { state: 'ready', text: `${name}.` } : { state: 'action', text: `${name}. The sandbox needs at least ${w.build}.${first}, so some Windows updates are missing.` }
}

/** Windows Sandbox is a part of Pro, Enterprise and Education. It is a different thing from Zorqel's sandbox and not needed for it. */
export const hasWindowsSandbox = (edition: string): boolean => /^(Professional|Enterprise|Education|IoTEnterprise)/i.test(edition)
export async function windowsSandboxOn(): Promise<boolean | null> {
  const out = await run('WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "(Get-CimInstance Win32_OptionalFeature -Filter \"Name='Containers-DisposableClientVM'\").InstallState"], 30_000)
  return /^\s*1\s*$/.test(out) ? true : /^\s*[23]\s*$/.test(out) ? false : null
}
