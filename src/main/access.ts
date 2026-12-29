import type { Permission } from '../shared/types'

/** Permissions the user gave for one chat or one task. Kept in memory only, so they end when Zorqel closes. */
export class HereAccess {
  private here = new Map<string, Set<string>>()

  has(scope: string, group: string): boolean { return this.here.get(scope)?.has(group) ?? false }
  list(scope: string): string[] { return [...(this.here.get(scope) ?? [])] }
  set(scope: string, group: string, mode: Permission): void {
    if (mode === 'ask') return this.drop(group) // Asking again holds everywhere at once.
    const groups = this.here.get(scope) ?? new Set<string>()
    if (mode === 'here') groups.add(group); else groups.delete(group)
    this.here.set(scope, groups)
  }
  /** A new chat or task takes over what the user chose before it had an id. */
  adopt(draft: string, id: string): void { const groups = this.here.get(draft); if (groups) { this.here.set(id, groups); this.here.delete(draft) } }
  drop(group: string): void { for (const groups of this.here.values()) groups.delete(group) }
}
