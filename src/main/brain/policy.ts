import { realpathSync } from 'node:fs'
import path from 'node:path'
import type { Rules } from '../../shared/types'
import { REMOVED } from './redact'

export interface ToolRequest {
  /** What OpenCode asks permission for. */
  action: string
  resources: string[]
  /** The tool the model called and its input. */
  tool: string
  input: Record<string, unknown>
  files: { file: string; status: string; patch: string }[] | null
  /** The engine noticed a folder outside the project in this call. */
  outside: boolean
}
export interface Decision { effect: 'allow' | 'ask' | 'deny'; reasons: string[]; message?: string; /** The question is only about packages for the project. */ packages?: boolean }

const lower = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)

/** Follows links, so a link inside the project that leads elsewhere counts as outside. */
export function insideFolder(folder: string, target: string): boolean {
  let at = path.resolve(target), rest = ''
  for (;;) {
    try { at = path.join(realpathSync.native(at), rest); break } catch {
      const up = path.dirname(at)
      if (up === at) return false
      rest = path.join(path.basename(at), rest)
      at = up
    }
  }
  let root: string
  try { root = realpathSync.native(folder) } catch { return false }
  const relative = path.relative(lower(root), lower(at))
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

export const EXAMPLE_NAME = /^\.env\.(example|sample|template)$/
export const SECRET_NAME = /^\.env(\..*)?$|\.env$|\.(pem|key|pfx|p12|jks|keystore|kdbx|ppk)$|^id_(rsa|dsa|ecdsa|ed25519)$|^\.(npmrc|pypirc|netrc|git-credentials)$|^credentials(\.json)?$/

/** Files that usually hold passwords or keys. Example files are fine. */
export function isSecretFile(file: string): boolean {
  const name = path.basename(file.replaceAll('\\', '/')).toLowerCase()
  if (EXAMPLE_NAME.test(name)) return false
  return SECRET_NAME.test(name)
}

const RISKS: [RegExp, string][] = [
  [/(^|[\s;&|(`'"/\\])(rm|rmdir|rd|del|erase|unlink|shred|ri|remove-item|rimraf)(\.exe)?(\s|$)|\bgit\s+(clean|reset|checkout|restore|stash|rm)\b|-delete\b|\bfind\b.*-exec\b/i, 'It may delete files or discard changes.'],
  [/\b(npm|pnpm|yarn|bun)(\.cmd)?\s+(i|in|install|ci|add|update|upgrade|up|link|dlx|create|init)\b|^\s*yarn\s*$|\b(npx|bunx|pipx|uvx)\b|\bpip3?\s+(install|uninstall|download)\b|-m\s+pip\b|\buv\s+(add|sync|pip|tool)\b|\bpoetry\s+(add|install|update)\b|\bconda\s+(install|create|update)\b|\bcargo\s+(install|add|update)\b|\bgo\s+(get|install)\b|\b(gem|bundle|composer)\s+(install|update|require|add)\b|\bdotnet\s+(add|restore|tool)\b|\b(winget|choco|scoop|brew|msiexec|apt|apt-get)\b/i, 'It may install software.'],
  [/\bgit\s+(push|send-email)\b|\bgh\s|\b(npm|pnpm|yarn|bun|cargo|poetry|twine|dotnet\s+nuget|docker)\s+(publish|push|upload)\b/i, 'It may push or publish code.'],
  [/\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|ssh|scp|sftp|ftp|rsync|telnet|nc|ncat|certutil|bitsadmin)\b|\bgit\s+(clone|fetch|pull|submodule|remote)\b|\b(https?|ftp|ssh):\/\/|\bdocker\s+(run|pull|build)\b|\b(aws|az|gcloud|kubectl)\s/i, 'It may use the network.'],
  [/\b(reg|sc|schtasks|setx|netsh|runas|sudo|takeown|icacls|bcdedit|diskpart|format|shutdown)(\.exe)?\s|\bset-executionpolicy\b|\bstart-process\b|\bnpm\s+config\b|\bgit\s+config\b/i, 'It may change system or program settings.'],
  [/\b(eval|iex|invoke-expression)\b|-enc(odedcommand)?\b|\bbase64\b|\$\(|`/i, 'It builds or runs hidden commands.'],
  [/(^|[\s"'/\\=])\.env\b(?!\.(example|sample|template))|\bid_(rsa|ed25519|ecdsa)\b|\.(pem|pfx|p12|key)\b|\.(npmrc|netrc|git-credentials)\b/i, 'It may read passwords or keys.']
]

const INSTALLS = 'It may install software.', PUSHES = RISKS[2]![1], SECRETS = RISKS[6]![1]
/**
 * What is left to ask about when the user always allows commands. In the sandbox a command reaches only the project, and never the rest of the device.
 * Passwords and keys would go to the model, and with the internet on, something could be published.
 */
const stillAsks = (reason: string, rules: Rules, online: boolean): boolean => reason === SECRETS || (reason === PUSHES && online) || (reason === INSTALLS && rules.packages !== 'always')
/** Package managers that put things into the project's own folders, and whose sites the sandbox knows. */
const FOR_PROJECT = /^(npm|pnpm|yarn|bun)(\.cmd)?\s+(i|in|install|ci|add)\b|^yarn\s*$|^(\S*[\\/])?pip3?(\.exe)?\s+install\b|^(\S*[\\/])?(python3?|py)(\.exe)?\s+(-\d\S*\s+)?-m\s+pip\s+install\b|^uv\s+(add|sync|pip\s+install)\b|^poetry\s+(add|install)\b|^cargo\s+(add|update)\b|^go\s+get\b|^(bundle|composer)\s+(install|require|add)\b|^dotnet\s+(add|restore)\b/i
const VENV = /^(\S*[\\/])?(python3?|py)(\.exe)?\s+(-\d\S*\s+)?-m\s+venv\s+[\w.\\/:-]+$/i
const partsOf = (command: string): string[] => command.split(/;|&&|\|\|?|\r?\n/).map((s) => s.trim().replace(/^&\s*/, '').replace(/^"([^"]+)"/, (_m, p: string) => p.replaceAll(' ', '_'))).filter(Boolean)
/** False for everything that is installed for the whole device, or comes from somewhere else. */
function onlyForProject(command: string): boolean {
  const risky = partsOf(command).filter((p) => RISKS[1]![0].test(p))
  return risky.length > 0 && risky.every((p) => FOR_PROJECT.test(p) && !/(^|\s)(-g|--global|--location|--prefix|--target|-t|--root|--user|--index-url|-i|--extra-index-url|--find-links|-f|--registry|--source|--break-system-packages)(=|\s|$)|git\+|:\/\/|\bfile:/i.test(p))
}
const nothingElse = (command: string): boolean => partsOf(command).every((p) => FOR_PROJECT.test(p) || VENV.test(p))

/** A best effort to spot risky commands. It cannot see what a program or script does, so it only ever adds questions. */
export const commandRisks = (command: string): string[] => RISKS.filter(([pattern]) => pattern.test(command)).map(([, reason]) => reason)

/** Looks for paths in a command that lead outside the project. A script can still reach anywhere, which no text check can see. */
export function reachesOutside(command: string, cwd: string, folder: string): boolean {
  if (/(^|[\s"'=<>(;|&])~|\$\{?(env:)?(home|userprofile|appdata|localappdata|temp|tmp|tmpdir|oldpwd|public|programdata|programfiles|systemroot|windir)\b|%[a-z_()0-9]+%|\\\\[\w.?]/i.test(command)) return true
  const quoted = [...command.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? '')
  const split = (part: string) => part.split(/[\s=<>|;&(),]+/)
  // Inside a text such as code for python -c, "for b in d:" ends with a letter and a colon, which is no drive.
  const inText = new Set(quoted.filter((q) => /\s/.test(q)).flatMap(split).filter((w) => /^[a-z]:$/i.test(w))), bare = new Set(split(command.replace(/"[^"]*"|'[^']*'/g, ' ')))
  const words = [command.replace(/["']/g, ''), ...quoted].flatMap(split).filter((w) => !inText.has(w) || bare.has(w))
  return [...quoted, ...words].some((word) => {
    if (/\s/.test(word) && !/[\\/]/.test(word)) return false // A text without any path in it.
    if (/^\w{2,}:\/\//.test(word)) return false // A web address. The network rule covers it.
    const drive = /(?:^|[^a-z])([a-z]):(?=$|[\\/])(.*)/i.exec(word) ?? /^\/([a-z])(?=$|\/)(.*)/i.exec(word)
    if (drive) return !/^\/c$/i.test(word) && !insideFolder(folder, `${drive[1]}:${drive[2] || '/'}`)
    if (/^\/(?!dev\/null$)\w+\/./.test(word)) return true
    return /(^|[\\/])\.\.($|[\\/])/.test(word) && !insideFolder(folder, path.resolve(cwd, word))
  })
}

/** The single place that decides what the main model may do without asking. Anything not recognised is refused. */
export function decide(r: ToolRequest, folder: string, rules: Rules, sandboxed = false, online = false): Decision {
  const target = (p: unknown) => path.resolve(folder, typeof p === 'string' && p ? p : '.')
  const inside = (p: unknown) => insideFolder(folder, target(p))
  const deny = (message: string): Decision => ({ effect: 'deny', reasons: [], message })
  const outside = 'It reaches outside the project folder. Undo does not cover that.'
  // The engine's file tools run outside the sandbox, so the same limits are applied here.
  const closed = 'The sandbox allows only the project folder, also for this tool. Continue without it, or ask the user to copy what you need into the project.'

  if (r.tool === 'update_plan' && r.action === 'update_plan') return { effect: 'allow', reasons: [] }
  if (['read', 'glob', 'grep'].includes(r.tool) && r.action === r.tool) {
    const real = [target(r.input.path), ...(r.tool === 'read' ? r.resources.map(target) : [])]
    if (real.some((p) => isSecretFile(p) || isSecretFile(resolved(p)))) return deny('Zorqel does not let models read files that usually hold passwords or keys. Continue without it.')
    if (r.tool !== 'read' && typeof r.input.pattern === 'string' && r.tool === 'glob' && (path.isAbsolute(r.input.pattern) || r.input.pattern.split(/[\\/]/).includes('..'))) return sandboxed ? deny(closed) : { effect: 'ask', reasons: [outside] }
    return real.every((p) => insideFolder(folder, p)) ? { effect: 'allow', reasons: [] } : sandboxed ? deny(closed) : { effect: 'ask', reasons: [outside] }
  }
  if (['edit', 'write'].includes(r.tool) && r.action === 'edit') {
    const paths = [target(r.input.path), ...r.resources.map(target), ...(r.files ?? []).map((f) => target(f.file))]
    if (paths.some((p) => /(^|[\\/])\.git([\\/]|$)/i.test(p) || /(^|[\\/])\.git([\\/]|$)/i.test(resolved(p)))) return deny('The .git folder must not be edited. Undo cannot protect it.')
    if (paths.some((p) => path.basename(p).includes(':'))) return deny('This file name is not allowed.')
    if (sandboxed && !paths.every((p) => insideFolder(folder, p))) return deny(closed)
    // Undo brings back a deleted file and the version before a change, so the permission covers these too.
    const free = rules.edits === 'always' && paths.every((p) => insideFolder(folder, p))
    if (!r.files?.length) return free && !paths.some(isSecretFile) ? { effect: 'allow', reasons: [] } : { effect: 'ask', reasons: ['The change could not be shown in advance.'] }
    if (r.files.some((f) => f.patch.split('\n').some((l) => l.startsWith('+') && l.includes(REMOVED)))) return deny(`Part of this file was hidden from you and shown as "${REMOVED}". Writing that text would destroy the real value. Make a smaller edit that leaves that line alone.`)
    const reasons = [
      ...(paths.every((p) => insideFolder(folder, p)) ? [] : [outside]),
      ...(!free && r.files.some((f) => f.status === 'deleted') ? ['It deletes a file.'] : []),
      ...(paths.some(isSecretFile) ? ['This file usually holds passwords or keys.'] : [])
    ]
    return { effect: reasons.length || rules.edits === 'ask' ? 'ask' : 'allow', reasons }
  }
  if (r.tool === 'shell' && r.action === 'shell' && typeof r.input.command === 'string') {
    if (r.input.background) return deny('Background commands are not available. Run a command that finishes on its own, or ask the user to start the server.')
    let reasons = [...(r.outside || !inside(r.input.workdir) || reachesOutside(r.input.command, target(r.input.workdir), folder) ? [outside] : []), ...commandRisks(r.input.command)]
    if (sandboxed && rules.shell === 'always') reasons = reasons.filter((x) => stillAsks(x, rules, online))
    const packages = sandboxed && reasons.join() === INSTALLS && onlyForProject(r.input.command)
    if (packages && rules.packages === 'always') reasons.length = 0
    // Nothing but the installation, so the permission for packages is enough.
    if (packages && rules.packages === 'always' && nothingElse(r.input.command)) return { effect: 'allow', reasons: [] }
    const known = rules.shell === 'always' || (rules.commands.includes(r.input.command) && target(r.input.workdir) === path.resolve(folder))
    return { effect: known && !reasons.length ? 'allow' : 'ask', reasons, ...(packages && reasons.length ? { packages } : {}) }
  }
  return deny('This tool is not available in Zorqel.')
}

function resolved(p: string): string { try { return realpathSync.native(p) } catch { return p } }
