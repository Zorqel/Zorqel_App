import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** Programs that projects commonly need. Only their own folders become readable in the sandbox. */
const KNOWN = ['python.exe', 'node.exe', 'git.exe', 'dotnet.exe', 'java.exe', 'go.exe', 'cargo.exe', 'rustc.exe', 'deno.exe', 'bun.exe', 'uv.exe', 'ruby.exe', 'php.exe', 'gcc.exe', 'cmake.exe', 'ninja.exe', 'make.exe', 'perl.exe', 'ffmpeg.exe']
const INNER = ['bin', 'cmd', 'scripts', 'shims']

export interface Tools { /** For PATH, in the user's order. */ path: string[]; /** Folders the sandbox may read. */ read: string[] }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
/** True for a folder that holds much more than one tool, such as the user folder or a drive. */
function broad(folder: string, home: string): boolean {
  const local = path.join(home, 'AppData', 'Local'), rest = path.relative(folder.toLowerCase(), home.toLowerCase())
  if (rest === '' || (!rest.startsWith('..') && !path.isAbsolute(rest))) return true
  if ([path.join(home, 'AppData'), local, path.join(home, 'AppData', 'Roaming'), path.join(local, 'Programs'), path.join(local, 'Microsoft'), ...['Documents', 'Desktop', 'Downloads', 'OneDrive'].map((d) => path.join(home, d))].some((d) => same(d, folder))) return true
  // Folders such as .cargo hold sign-in data next to the programs.
  return same(path.dirname(folder), home) && path.basename(folder).startsWith('.')
}

export function findTools(paths = process.env.PATH ?? '', home = homedir()): Tools {
  const result: Tools = { path: [], read: [] }, add = (list: string[], f: string) => { if (!list.some((x) => same(x, f))) list.push(f) }
  for (const raw of paths.split(';')) {
    const folder = raw.trim().replace(/^"|"$/g, '').replace(/[\\/]+$/, '')
    if (!folder || !path.isAbsolute(folder) || /[\\/]WindowsApps(\\|$)/i.test(folder)) continue
    if (!KNOWN.some((exe) => (statSync(path.join(folder, exe), { throwIfNoEntry: false })?.size ?? 0) > 0)) continue
    let real = folder
    try { real = realpathSync.native(folder) } catch { /* The folder itself is used. */ }
    const roots = [folder, real].map((f) => (INNER.includes(path.basename(f).toLowerCase()) && !broad(path.dirname(f), home) && path.dirname(path.dirname(f)) !== path.dirname(f) ? path.dirname(f) : f)).filter((f) => !broad(f, home))
    if (!roots.length) continue
    add(result.path, folder)
    for (const r of roots) add(result.read, r)
    const scripts = path.join(folder, 'Scripts')
    if (existsSync(path.join(folder, 'python.exe')) && existsSync(scripts)) add(result.path, scripts)
  }
  return result
}
