import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, totalmem } from 'node:os'
import path from 'node:path'
import type { SandboxLimits, SandboxStatus } from '../../shared/types'
import { insideFolder } from '../brain/policy'
import { Gate, NOT_PUBLIC, PACKAGE_SITES } from './gate'
import { findTools } from './tools'

/** Microsoft's MXC, checked before the first use so only the tested version runs. Source: docs/DECISIONS.md, D30 and D31. */
export const MXC = '1.3.0'
const HASHES: Record<string, string> = {
  '@microsoft/mxc-sdk/bin/x64/mxc_ffi.dll': '0d62024eff85addabefce4709e470c07981b298dedbc9cf8aebfe10c26574576',
  '@koromix/koffi-win32-x64/win32_x64/koffi.node': '9b218f4be2565231164c16f4d9b06d36f55b70ba05d4cbffad9e1c17226f7142'
}
const SYSTEM = process.env.SystemRoot ?? 'C:\\Windows', POWERSHELL = path.join(SYSTEM, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const KEEP = 2_000_000

/** A separate process for each program, because the limits and a crash then count for this one only. */
export interface Helper { send(message: object): void; onMessage(listener: (message: any) => void): void; onExit(listener: () => void): void; kill(): void }
export type Launch = (file: string) => Helper

export interface Spec {
  /** Whose packages and temporary files it uses. */
  project: string
  folder: string
  /** Where it starts, when that is not the project folder itself. */
  cwd?: string
  command: string
  /** Sites it may reach, by name. None: no network at all. */
  sites?: readonly string[]
  /** The whole internet, but not the home network and not this device. */
  online?: boolean
  /** No time limit when it is 0. */
  ms?: number
  /** Starts it through the relay, which passes websites out without a network. */
  relay?: boolean
}
export interface Outcome { /** null when it was ended. */ exit: number | null; output: string; timedOut: boolean; /** Sites it wanted and did not get. */ refused: string[] }
export interface Program { write(data: Uint8Array): void; /** Freezes a tested program with a window, or lets it go on. */ pause(on: boolean): void; stop(): Promise<void>; done: Promise<{ code: number | null; timedOut: boolean; refused: string[] }> }

/**
 * Windows lets everything out except to these addresses: the home network, and what is not on the open internet. A test server in the sandbox can still be reached from inside.
 * hostLoopback closes the programs on this device, so the addresses of this device are not in the list.
 */
export const ONLINE = { egress: { default: 'allow', deny: [{ to: NOT_PUBLIC.map((cidr) => ({ cidr })) }] }, ingress: { default: 'deny', hostLoopback: 'deny' } }

/** The sandbox itself did not work. The command did not run. */
export class SandboxError extends Error {}

/** Quotes one argument the way Windows programs read it. */
export const quote = (text: string): string => `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
/** PowerShell writes in an old character set by default, which breaks letters such as é. */
const UTF8 = 'try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch {}\n'
export const powershell = (command: string, inside: boolean): string[] => ['-NoLogo', '-NoProfile', '-NonInteractive', ...(inside ? ['-ExecutionPolicy', 'Bypass'] : []), '-Command', UTF8 + command]

export class Sandbox {
  private state: SandboxStatus = { state: 'unknown', reason: '' }
  private checking: Promise<SandboxStatus> | null = null
  private running = new Set<Program>()
  onChange: (status: SandboxStatus) => void = () => {}
  /** Says why the sandbox may not run yet, or null. */
  allowed: () => string | null = () => null
  /** Folders of tools that Zorqel got for the user. */
  extra: () => string[] = () => []

  /** `files`: the folder with MXC and the helper. `home`: where each project's packages and temporary files are kept. */
  constructor(private launch: Launch, private files: string, private home: string, private limits: () => SandboxLimits) {}

  get status(): SandboxStatus { return this.state }
  box(project: string): string { return path.join(this.home, project.replace(/[^\w-]/g, '')) }

  /** Asks MXC, then proves it with a real command: it must write in its own folder and must not read outside of it. */
  check(again = false): Promise<SandboxStatus> {
    const no = this.allowed()
    // Not remembered, because the user can change it at any time.
    if (no) { this.checking = null; this.state = { state: 'off', reason: no, part: 'notice' }; this.onChange(this.state); return Promise.resolve(this.state) }
    if (this.checking && !again) return this.checking
    const work = this.prove().catch((e: Error): SandboxStatus => ({ state: 'off', reason: e.message, part: 'test' })).then((s) => { this.state = s; this.onChange(s); return s })
    return (this.checking = work)
  }

  private async prove(): Promise<SandboxStatus> {
    const off = (reason: string, part: SandboxStatus['part'] = 'support'): SandboxStatus => ({ state: 'off', reason, part })
    if (process.platform !== 'win32' || process.arch !== 'x64') return off('The sandbox needs Windows on a 64-bit Intel or AMD processor.')
    for (const [file, hash] of Object.entries(HASHES)) {
      const at = path.join(this.files, 'node_modules', file)
      if (!existsSync(at)) return off('A part of the sandbox is missing. Please install Zorqel again.', 'files')
      if (createHash('sha256').update(readFileSync(at)).digest('hex') !== hash) return off('A part of the sandbox is not the version Zorqel was built with, so it is not used. Please install Zorqel again.', 'files')
    }
    const support = await this.ask()
    // The older kind would change the permissions of the user's own files, so it is not used.
    if (support.tier !== 'base-container' || support.needsDaclAugmentation) return off(`Windows does not support the sandbox on this device yet.${support.error ? ` Windows says: ${support.error}.` : ''} It needs Windows 11, version 24H2 or newer, with current updates.`)
    const id = `check-${randomUUID()}`, box = this.box(id), folder = path.join(box, 'project'), canary = path.join(this.home, `${id}.txt`), word = randomUUID()
    mkdirSync(folder, { recursive: true })
    writeFileSync(canary, word)
    try {
      const r = await this.run({ project: id, folder, command: `Set-Content inside.txt works; Get-Content inside.txt; Get-Content -ErrorAction SilentlyContinue '${canary}'; try { Set-Content -ErrorAction Stop '${canary}' changed } catch {}; exit 0`, ms: 20_000 })
      if (!r.output.includes('works')) return off(`The test command in the sandbox did not work. ${r.output.trim().slice(0, 300)}`, 'test')
      if (r.output.includes(word) || readFileSync(canary, 'utf8') !== word) return off('The sandbox did not block a file outside the project, so it is not used.', 'test')
      return { state: 'ready', reason: '' }
    } finally { rmSync(canary, { force: true }); rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
  }

  private ask(): Promise<{ tier?: string; needsDaclAugmentation?: boolean; error?: string }> {
    return new Promise((resolve, reject) => {
      const helper = this.launch(path.join(this.files, 'helper.mjs')), end = (work: () => void) => { clearTimeout(timer); helper.kill(); work() }
      const timer = setTimeout(() => end(() => reject(new Error('The sandbox did not answer.'))), 20_000)
      helper.onExit(() => end(() => reject(new Error('The sandbox helper could not start.'))))
      helper.onMessage((m) => { if (m.type === 'ready') helper.send({ type: 'support' }); else if (m.type === 'support') end(() => resolve(m.support)); else if (m.type === 'failed') end(() => reject(new Error(m.message))) })
    })
  }

  /** Runs one command to its end. */
  async run(spec: Spec, signal?: AbortSignal, live?: (output: string) => void): Promise<Outcome> {
    let output = ''
    const decoders = { out: new TextDecoder(), err: new TextDecoder() }
    signal?.throwIfAborted()
    const program = await this.start(spec, (from, data) => {
      output += decoders[from].decode(data, { stream: true })
      if (output.length > KEEP * 1.5) output = `${output.slice(0, KEEP / 4)}\n[Zorqel cut a part of this output]\n${output.slice(-KEEP * 0.75)}`
      live?.(output)
    })
    const stop = () => void program.stop()
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
    try { const { code, timedOut, refused } = await program.done; return { exit: timedOut || signal?.aborted ? null : code, output, timedOut, refused } } finally { signal?.removeEventListener('abort', stop) }
  }

  /** Starts a program. Resolves when it runs, and throws a SandboxError when it could not start in the sandbox. */
  async start(spec: Spec, data: (from: 'out' | 'err', data: Uint8Array) => void, relay?: { begin(write: Program['write']): void; ports(open: number[]): void }): Promise<Program> {
    const box = this.box(spec.project), limits = this.limits(), gate = spec.sites?.length && !spec.online ? new Gate(spec.sites) : null
    for (const d of ['tmp', 'home/AppData/Roaming', 'home/AppData/Local']) mkdirSync(path.join(box, d), { recursive: true })
    const proxy = gate ? await gate.start() : null, request = this.request(spec, box, proxy), helper = this.launch(path.join(this.files, 'helper.mjs'))
    let settle!: (r: { code: number | null; timedOut: boolean; refused: string[] }) => void, over = false
    const done = new Promise<{ code: number | null; timedOut: boolean; refused: string[] }>((r) => { settle = r })
    const program: Program = { done, write: (d) => helper.send({ type: 'in', data: d }), pause: (on) => helper.send({ type: 'pause', on }), stop: async () => { helper.kill(); await done } }
    const end = (code: number | null, timedOut: boolean) => { if (over) return; over = true; this.running.delete(program); gate?.close(); helper.kill(); settle({ code, timedOut, refused: [...(gate?.refused ?? [])] }) }
    this.running.add(program)
    relay?.begin(program.write)
    return new Promise<Program>((resolve, reject) => {
      const failed = (why: string) => { end(null, false); reject(new SandboxError(why)) }
      const timer = setTimeout(() => failed('The sandbox did not start in time.'), 30_000)
      helper.onExit(() => { clearTimeout(timer); failed('The sandbox helper closed unexpectedly.') })
      helper.onMessage((m) => {
        if (m.type === 'ready') helper.send({ type: 'start', request, limits: { memoryMb: Math.min(limits.memoryMb, Math.floor(totalmem() / 1048576)), processes: limits.processes }, ports: !!relay })
        else if (m.type === 'started') { clearTimeout(timer); resolve(program) }
        else if (m.type === 'out' || m.type === 'err') { if (!over) data(m.type, m.data) }
        else if (m.type === 'ports') { if (!over) relay?.ports(m.ports) }
        else if (m.type === 'exit') end(m.code, m.timedOut)
        else if (m.type === 'failed') { clearTimeout(timer); failed(m.message) }
      })
    })
  }

  private request(spec: Spec, box: string, proxy: string | null): object {
    const tools = findTools([process.env.PATH ?? '', ...this.extra()].join(';')), relay = path.join(this.files, 'relay'), home = path.join(box, 'home'), tmp = path.join(box, 'tmp'), user = path.join(box, 'python')
    const scripts = existsSync(user) ? readdirSync(user).map((d) => path.join(user, d, 'Scripts')).filter((d) => existsSync(d)) : []
    const command = `${quote(POWERSHELL)} ${powershell(spec.command, true).map((a) => (/^[-\w]+$/.test(a) ? a : quote(a))).join(' ')}`
    return {
      command: spec.relay ? `${quote(path.join(relay, 'zorqel-relay.exe'))} ${command}` : command,
      workingDirectory: spec.cwd ?? spec.folder,
      // Nothing from the user's own environment, because it can hold keys.
      environment: {
        SystemRoot: SYSTEM, windir: SYSTEM, SystemDrive: SYSTEM.slice(0, 2), ComSpec: path.join(SYSTEM, 'System32', 'cmd.exe'), PATHEXT: '.COM;.EXE;.BAT;.CMD', OS: 'Windows_NT',
        PATH: [...scripts, path.join(box, 'npm-global'), ...tools.path, path.join(SYSTEM, 'System32'), SYSTEM, path.join(SYSTEM, 'System32', 'Wbem'), path.dirname(POWERSHELL)].join(';'),
        TEMP: tmp, TMP: tmp, USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
        ProgramFiles: process.env.ProgramFiles ?? 'C:\\Program Files', 'ProgramFiles(x86)': process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', ProgramData: process.env.ProgramData ?? 'C:\\ProgramData', PUBLIC: home,
        NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS ?? '4', PROCESSOR_ARCHITECTURE: 'AMD64', ZORQEL_SANDBOX: '1',
        // What would be a global package lands in the project's own folder.
        npm_config_cache: path.join(box, 'npm-cache'), npm_config_prefix: path.join(box, 'npm-global'), npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false',
        PIP_CACHE_DIR: path.join(box, 'pip-cache'), PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONUSERBASE: user, PYTHONIOENCODING: 'utf-8',
        // Windows knows no user folder in the sandbox, so PowerShell would put its cache into the project.
        PSModuleAnalysisCachePath: path.join(box, 'powershell-cache'), CARGO_HOME: path.join(box, 'cargo'), GOPATH: path.join(box, 'go'), NUGET_PACKAGES: path.join(box, 'nuget'), DOTNET_CLI_TELEMETRY_OPTOUT: '1',
        // .git is read-only, so git must not try to refresh its index.
        GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
        // Node looks at every parent folder of a file, and the user folder is closed.
        ...(insideFolder(homedir(), spec.folder) || tools.path.some((t) => existsSync(path.join(t, 'node.exe')) && insideFolder(homedir(), t)) ? { NODE_OPTIONS: '--preserve-symlinks --preserve-symlinks-main' } : {}),
        ...tkinter(tools.path),
        // Without a network, trying again only costs time.
        ...(proxy ? { NODE_USE_ENV_PROXY: '1' } : spec.online ? {} : { PIP_RETRIES: '0', npm_config_fetch_retries: '0' })
      },
      filesystem: { readwritePaths: [spec.folder, box], readonlyPaths: [...tools.read, relay, ...gitFolders(spec.folder)] },
      network: proxy ? { egress: { default: 'deny' }, ingress: { default: 'allow', hostLoopback: 'allow' }, runtimeConfig: { networkProxy: proxy } } : spec.online ? ONLINE : { egress: { default: 'deny' }, ingress: { default: 'deny', hostLoopback: 'deny' } },
      ui: { disable: false, clipboard: 'none', allowInputInjection: false },
      containment: { type: 'processcontainer' },
      ...(spec.ms === 0 ? {} : { timeoutMs: spec.ms ?? this.limits().minutes * 60_000 })
    }
  }

  /** Removes a project's packages and temporary files that Zorqel keeps for it. */
  clear(project: string, only?: 'tmp'): void { rmSync(only ? path.join(this.box(project), only) : this.box(project), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
  /** At the start nothing runs, so everything temporary can go. */
  tidy(): void { if (existsSync(this.home)) for (const d of readdirSync(this.home)) rmSync(d.startsWith('check-') ? path.join(this.home, d) : path.join(this.home, d, 'tmp'), { recursive: true, force: true }) }
  async stopAll(): Promise<void> { await Promise.all([...this.running].map((p) => p.stop())) }
}

/** Python's tkinter looks at every parent folder of its files too, and finds nothing when the user folder is closed. The long form of a path makes it go there directly. */
function tkinter(paths: string[]): Record<string, string> {
  const python = paths.find((p) => existsSync(path.join(p, 'python.exe'))), tcl = python && path.join(python, 'tcl')
  if (!tcl || !existsSync(tcl)) return {}
  const find = (name: string, file: string) => readdirSync(tcl).find((d) => d.startsWith(name) && existsSync(path.join(tcl, d, file))), t = find('tcl', 'init.tcl'), k = find('tk', 'tk.tcl')
  return { ...(t ? { TCL_LIBRARY: `\\\\?\\${path.join(tcl, t)}` } : {}), ...(k ? { TK_LIBRARY: `\\\\?\\${path.join(tcl, k)}` } : {}) }
}

/** Version data of the project and of projects inside it. The main one is protected also while it does not exist, so nobody can plant one with hooks. */
export function gitFolders(folder: string): string[] {
  const found = [path.join(folder, '.git')], look = (at: string, depth: number) => {
    for (const d of readdirSync(at, { withFileTypes: true })) {
      if (!d.isDirectory() || ['node_modules', '.venv', 'venv', '.git'].includes(d.name)) continue
      const inner = path.join(at, d.name)
      if (existsSync(path.join(inner, '.git'))) found.push(path.join(inner, '.git'))
      if (depth > 1) look(inner, depth - 1)
    }
  }
  try { look(folder, 3) } catch { /* A folder that cannot be read has nothing to protect. */ }
  return found
}

/** Commands that get packages. They may use the package sites, after the user allowed them. */
export const installs = (command: string): boolean => /\b(npm|pnpm|yarn|bun)(\.cmd)?\s+(i|in|install|ci|add|update|upgrade|up|dlx|create|init|exec)\b|^\s*yarn\s*$|\b(npx|bunx|pipx|uvx)(\.cmd)?\b|\bpip3?(\.exe)?["']?\s+(install|download)\b|-m\s+pip\s+(install|download)\b|\buv\s+(add|sync|pip|tool|run)\b|\bpoetry\s+(add|install|update)\b|\bcargo\s+(install|add|update|fetch|build|test|run)\b|\bgo\s+(get|install|mod)\b|\b(gem|bundle|composer)\s+(install|update|require|add)\b|\bdotnet\s+(add|restore|build|test|run|tool)\b/i.test(command)
export { PACKAGE_SITES }
