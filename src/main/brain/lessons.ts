import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { NoteTags } from '../../shared/types'
import { SKIPPED_FOLDERS } from './checkpoint'
import { ProjectReader } from './reader'
import { removeSecrets } from './redact'

/** What general lessons are matched against. Empty lists mean that nothing is known yet, as in a new project. */
export type Stack = NoteTags

const LANGUAGES: Record<string, string> = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', mts: 'typescript', py: 'python', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', cs: 'c#', cpp: 'c++', cc: 'c++', hpp: 'c++', c: 'c', rb: 'ruby', php: 'php', swift: 'swift', dart: 'dart', lua: 'lua', sql: 'sql', ps1: 'powershell', sh: 'shell' }
const FRAMEWORKS = ['react', 'vue', 'svelte', 'angular', 'next', 'nuxt', 'astro', 'electron', 'express', 'fastify', 'nestjs', 'vite', 'vitest', 'jest', 'playwright', 'prisma', 'drizzle', 'tailwindcss', 'django', 'flask', 'fastapi', 'pytest', 'sqlalchemy', 'pandas', 'pytorch', 'spring', 'rails', 'laravel', 'unity', 'godot', 'tokio', 'axum', 'three', 'sqlite']
export const SYSTEM = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'

/** Languages and frameworks of a project, from file endings and the usual lists of packages. */
export function stackOf(folder: string): Stack {
  const languages = new Set<string>(), frameworks = new Set<string>()
  let seen = 0
  const walk = (dir: string, depth: number): void => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (++seen > 4000) return
      if (e.isDirectory()) { if (depth < 5 && !SKIPPED_FOLDERS.includes(e.name.toLowerCase())) walk(path.join(dir, e.name), depth + 1); continue }
      const language = LANGUAGES[path.extname(e.name).slice(1).toLowerCase()]
      if (language) languages.add(language)
    }
  }
  walk(folder, 0)
  const read = (name: string) => { try { return existsSync(path.join(folder, name)) ? readFileSync(path.join(folder, name), 'utf8').slice(0, 200_000).toLowerCase() : '' } catch { return '' } }
  const lists = ['package.json', 'requirements.txt', 'pyproject.toml', 'cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'gemfile', 'composer.json'].map(read).join('\n')
  for (const f of FRAMEWORKS) if (new RegExp(`(^|[^a-z0-9])@?${f}([^a-z0-9]|$)`, 'm').test(lists)) frameworks.add(f)
  return { languages: [...languages], frameworks: [...frameworks], systems: [SYSTEM] }
}

/** A tag only shuts a lesson out when the project is known to use something else. */
export function fits(tags: NoteTags, stack: Stack, text: string): boolean {
  const said = text.toLowerCase(), one = (wanted: string[], have: string[]) => !wanted.length || !have.length || wanted.some((w) => have.includes(w) || said.includes(w))
  return one(tags.languages, stack.languages) && one(tags.frameworks, stack.frameworks) && one(tags.systems, stack.systems)
}

const SAME: Record<string, string> = { js: 'javascript', node: 'javascript', 'node.js': 'javascript', nodejs: 'javascript', ts: 'typescript', py: 'python', csharp: 'c#', cpp: 'c++', golang: 'go', win: 'windows', win32: 'windows', mac: 'macos', darwin: 'macos', 'react.js': 'react', 'next.js': 'next', 'vue.js': 'vue' }
/** Accepts what a model or a file says, and keeps only short plain words. */
export function toTags(v: any): NoteTags {
  const list = (x: unknown) => [...new Set((Array.isArray(x) ? x : typeof x === 'string' ? x.split(',') : []).filter((t): t is string => typeof t === 'string').map((t) => t.trim().toLowerCase()).map((t) => SAME[t] ?? t).filter((t) => /^[a-z0-9][a-z0-9 .+#-]{0,29}$/.test(t) && !['any', 'all', 'none', 'general'].includes(t)))].slice(0, 6)
  return { languages: list(v?.languages), frameworks: list(v?.frameworks), systems: list(v?.systems) }
}

const COMMON_NAMES = /^(app|apps|test|tests|sample|samples|src|project|projects|main|web|website|api|server|client|code|demo|example|tool|tools|new|data|game|site|backend|frontend|lib|core)$/i
const KNOWN_FILES = /^(package(-lock)?\.json|tsconfig\.json|node\.js|next\.js|vue\.js|react\.js|three\.js|d3\.js|express\.js|readme\.md|design\.md|plan\.md|changelog\.md|index\.html|requirements\.txt|pyproject\.toml|cargo\.toml|go\.mod|pom\.xml|compose\.ya?ml)$/i

/** Finds what must not be in a general lesson, because it could tell something about a project. Returns the reasons in words. */
export function privateParts(text: string, projects: { name: string; folder: string }[]): string[] {
  const out = new Set<string>(), escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (removeSecrets(text) !== text) out.add('It contains something that looks like a password or key.')
  if (/\b[a-z]:[\\/]|\\\\\w|(^|[\s"'`(])(~|\.{0,2})\/[\w.-]+\/[\w.-]+|\b[\w.-]+[\\/][\w./\\-]*\.[a-z]\w{0,4}\b/i.test(text)) out.add('It contains a path.')
  for (const [name] of text.matchAll(/\b[\w-]+\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|cs|cpp|hpp|rb|php|swift|dart|lua|sql|css|scss|html|vue|svelte|json|ya?ml|toml|md|txt|ini|cfg|ps1|sh)\b/gi)) if (!KNOWN_FILES.test(name)) out.add(`It names the file "${name}".`)
  if (/\bhttps?:\/\/|\b\d{1,3}(\.\d{1,3}){3}\b|[\w.+-]+@[\w-]+\.\w{2,}/i.test(text)) out.add('It contains an address.')
  if (/```|=>|[;{}]\s*(\n|$)|\bfunction\s*\w*\s*\(|\)\s*\{/.test(text)) out.add('It contains code.')
  for (const p of projects) for (const name of new Set([p.name, path.basename(p.folder)])) if (name.length >= 3 && !COMMON_NAMES.test(name) && new RegExp(`(^|[^\\p{L}\\d])${escape(name)}($|[^\\p{L}\\d])`, 'iu').test(text)) out.add(`It names the project "${name}".`)
  // Names such as parseInvoice are only private when one of the projects defines them.
  const names = [...new Set([...text.matchAll(/\b[a-z]+[A-Z]\w*\b|\b[A-Z][a-z]+[A-Z]\w*\b|\b[A-Za-z]\w*_\w+\b|\b[A-Za-z_]\w{2,}(?=\()/g)].map((m) => m[0]))].slice(0, 20)
  if (names.length) {
    const defined = new RegExp(`\\b(?:function|class|const|let|var|def|type|interface|enum|struct|fn|func|void|static|async)\\s+(${names.map(escape).join('|')})\\b|^\\s*(${names.map(escape).join('|')})\\s*\\([^)]*\\)\\s*\\{`, 'm')
    for (const p of projects) try { new ProjectReader(p.folder).each('.', (_file, body) => { const m = defined.exec(body); if (m) out.add(`It names "${m[1] ?? m[2]}", which is code from "${p.name}".`); return !m }) } catch { /* The folder may be gone. */ }
  }
  return [...out]
}
