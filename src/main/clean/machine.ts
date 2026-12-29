import { execFile, spawn } from 'node:child_process'
import { existsSync, statfsSync } from 'node:fs'
import path from 'node:path'
import { hasWindowsSandbox, readWindows } from '../setup/windows'
import { hardware, type Machine } from './clean'

const root = process.env.SystemRoot ?? 'C:\\Windows', system = path.join(root, 'System32'), POWERSHELL = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
export const FEATURE = 'Containers-DisposableClientVM'
const run = (exe: string, args: string[], ms = 20_000) => new Promise<{ code: number | null; out: string }>((resolve) => { const c = execFile(exe, args, { windowsHide: true, timeout: ms, encoding: 'utf8' }, (_e, out) => resolve({ code: c.exitCode, out: String(out ?? '') })) })
const WSB = () => path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps', 'wsb.exe')

/** Names of its programs, old and new version. Services of Windows that stay in the background are not in the list. */
const WINDOWS = /^WindowsSandbox(Client|RemoteSession)?\.exe$/i
export function openFrom(tasklist: string): string[] { return [...tasklist.matchAll(/^"([^"]+)","(\d+)"/gm)].filter(([, name]) => WINDOWS.test(name!)).map(([, , id]) => id!) }

export const realMachine: Machine = {
  async offered() { const w = await readWindows(); return !!w && w.build >= 18362 && /^(AMD64|x64)$/i.test(w.arch) && hasWindowsSandbox(w.edition) },
  on: () => existsSync(path.join(system, 'WindowsSandbox.exe')),
  async lacks() {
    const { out } = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', '"$((Get-CimInstance Win32_ComputerSystem).HypervisorPresent) $((Get-CimInstance Win32_Processor | Select-Object -First 1).VirtualizationFirmwareEnabled)"'], 30_000)
    let free = Infinity
    try { const s = statfsSync(root); free = s.bavail * s.bsize } catch { /* Not known. */ }
    return hardware(/True/i.test(out) ? true : /False/i.test(out) ? false : null, free)
  },
  open: async () => openFrom((await run(path.join(system, 'tasklist.exe'), ['/fo', 'csv', '/nh', '/fi', 'IMAGENAME eq WindowsSandbox*'])).out),
  start(file) { spawn(path.join(system, 'WindowsSandbox.exe'), [file], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref() },
  async close(ids) {
    // The new version has a command for it, which also ends its virtual machine cleanly.
    if (existsSync(WSB())) { const { out } = await run(WSB(), ['list', '--raw']), found = [...out.matchAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi)].map((m) => m[0]); if (found.length === 1) await run(WSB(), ['stop', '--id', found[0]!], 40_000) }
    const left = (await realMachine.open()).filter((x) => ids.includes(x))
    for (const id of left) await run(path.join(system, 'taskkill.exe'), ['/PID', id, '/T', '/F'])
  },
  async turnOn() {
    // Only this one program of Windows gets the rights, for this one feature. Windows shows its own question for that.
    const script = `try { $p = Start-Process '${path.join(system, 'dism.exe')}' -ArgumentList '/online /enable-feature /featurename:${FEATURE} /all /norestart' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop; exit $p.ExitCode } catch { exit 1223 }`
    const { code } = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], 900_000)
    return code === 0 ? 'done' : code === 3010 ? 'restart' : code === 1223 ? 'cancelled' : 'failed'
  }
}
