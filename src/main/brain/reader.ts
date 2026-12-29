import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { SKIPPED_FOLDERS } from './checkpoint'
import { insideFolder, isSecretFile } from './policy'

const MAX_FILE = 2_000_000, MAX_LINES = 600, MAX_HITS = 60, MAX_NAMES = 400, MAX_SCANNED = 20_000

/** Everything the planner can do with a project: read, list and search. This class has no way to write or to run anything. */
export class ProjectReader {
  /** The version of each file this reader was shown first. */
  readonly hashes = new Map<string, string>()
  constructor(private folder: string) {}

  /** The file's real name inside the project. Throws for anything another model may not see. */
  resolve(name: string): { full: string; name: string } {
    const wanted = path.resolve(this.folder, name)
    if (!insideFolder(this.folder, wanted)) throw new Error('This is outside the project folder.')
    let full: string
    try { full = realpathSync.native(wanted) } catch { throw new Error('This file or folder does not exist.') }
    const relative = path.relative(realpathSync.native(this.folder), full).replaceAll('\\', '/')
    if (isSecretFile(wanted) || isSecretFile(full)) throw new Error('Files that usually hold passwords or keys cannot be read.')
    if (relative.split('/').some((part) => ['.git', '.hg', '.svn'].includes(part.toLowerCase()))) throw new Error('Version control data cannot be read.')
    return { full, name: relative }
  }

  text(name: string): { name: string; text: string } {
    const file = this.resolve(name), stat = statSync(file.full)
    if (!stat.isFile()) throw new Error('This is not a file.')
    if (stat.size > MAX_FILE) throw new Error('This file is too large to read.')
    const bytes = readFileSync(file.full)
    if (bytes.includes(0)) throw new Error('This is not a text file.')
    if (!this.hashes.has(file.name)) this.hashes.set(file.name, createHash('sha256').update(bytes).digest('hex'))
    return { name: file.name, text: bytes.toString('utf8') }
  }

  read(name: string, from = 1): string {
    const lines = this.text(name).text.split(/\r?\n/), start = Math.max(1, Math.floor(from))
    const part = lines.slice(start - 1, start - 1 + MAX_LINES)
    return part.map((l, i) => `${start + i}: ${l.slice(0, 1000)}`).join('\n') + (lines.length > start - 1 + part.length ? `\n(${lines.length} lines in total)` : '')
  }

  list(name = '.'): string {
    const { full } = this.resolve(name)
    const names = readdirSync(full, { withFileTypes: true }).filter((e) => !isSecretFile(e.name)).map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort()
    return names.slice(0, MAX_NAMES).join('\n') + (names.length > MAX_NAMES ? `\n(${names.length} entries in total)` : '') || '(empty)'
  }

  /** Plain text, not a pattern, so a hostile search cannot hang the app. */
  search(text: string, name = '.'): string {
    if (text.trim().length < 2) throw new Error('Search for at least 2 characters.')
    const hits: string[] = [], want = text.toLowerCase()
    this.each(name, (file, body) => {
      body.split(/\r?\n/).forEach((line, i) => { if (hits.length < MAX_HITS && line.toLowerCase().includes(want)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 300)}`) })
      return hits.length < MAX_HITS
    })
    return hits.join('\n') || 'No matches found.'
  }

  /** Visits the text files of the project until `visit` returns false. */
  each(name: string, visit: (file: string, text: string) => boolean): void {
    let seen = 0
    const walk = (dir: string): boolean => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (++seen > MAX_SCANNED) return false
        if (e.isDirectory()) { if (!SKIPPED_FOLDERS.includes(e.name.toLowerCase()) && !walk(full)) return false } else if (e.isFile() && !isSecretFile(e.name)) {
          try {
            if (statSync(full).size > MAX_FILE) continue
            const bytes = readFileSync(full)
            if (!bytes.includes(0) && !visit(path.relative(realpathSync.native(this.folder), full).replaceAll('\\', '/'), bytes.toString('utf8'))) return false
          } catch { /* A file that disappeared or is locked is skipped. */ }
        }
      }
      return true
    }
    const { full, name: at } = this.resolve(name)
    if (statSync(full).isFile()) visit(at, this.text(at).text); else walk(full)
  }
}
