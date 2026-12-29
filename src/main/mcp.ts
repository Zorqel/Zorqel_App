import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Payload } from '../shared/ipc'
import { isLocalAddress } from '../shared/network'
import type { McpServer, Permission } from '../shared/types'
import { HereAccess } from './access'
import type { Db, Row } from './db'
import { PRESETS } from './presets'
import { redact, type FetchLike, type ToolSpec } from './providers/common'
import type { Vault } from './vault'

interface Live { client: Client | null; state: McpServer['state']; error: string | null; tools: { name: string; description: string; schema: Record<string, unknown> }[] }
export interface BoundTool extends ToolSpec { serverId: string; serverName: string; toolName: string; /** An online service. */ web: boolean }

export class McpManager {
  private live = new Map<string, Live>()
  readonly here = new HereAccess()

  constructor(private db: Db, private vault: Vault, private version: string, private changed: () => void, private fetch: FetchLike, private data = '', private toolFolder = 'tools') {}

  startEnabled(): void { for (const r of this.db.all('SELECT * FROM mcp_servers WHERE enabled = 1')) void this.connect(r) }

  async list(): Promise<McpServer[]> {
    const rows = this.db.all('SELECT * FROM mcp_servers ORDER BY created_at')
    return Promise.all(rows.map(async (r) => {
      const live = this.live.get(r.id)
      return {
        id: r.id, name: r.name, transport: r.transport, command: r.command, args: JSON.parse(r.args), url: r.url, enabled: !!r.enabled, preset: r.preset, option: r.option,
        mode: r.mode, web: isWeb(r),
        secretNames: Object.keys(await this.secrets(r.id).catch(() => ({}))),
        state: live?.state ?? 'off', error: live?.error ?? null, tools: (live?.tools ?? []).map(({ name, description }) => ({ name, description }))
      }
    }))
  }

  async save(input: Payload<'mcp.save'>): Promise<McpServer> {
    if (input.transport === 'stdio' && !input.command) throw new Error('Please enter the program to start.')
    if (input.transport === 'http' && !/^https?:\/\/\S+$/i.test(input.url)) throw new Error('Please enter an address that starts with http:// or https://')
    if (this.db.get('SELECT 1 FROM mcp_servers WHERE name = ? COLLATE NOCASE AND id IS NOT ?', input.name, input.id ?? null)) throw new Error('Another tool server already has this name.')
    const id = input.id ?? randomUUID()
    if (input.secrets) {
      if (Object.keys(input.secrets).length) await this.vault.set(`mcp:${id}`, JSON.stringify(input.secrets))
      else this.vault.remove(`mcp:${id}`)
    }
    this.db.run(`INSERT INTO mcp_servers (id, name, transport, command, args, url, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, transport = excluded.transport, command = excluded.command, args = excluded.args, url = excluded.url, enabled = 0`,
      id, input.name, input.transport, input.command, JSON.stringify(input.args), input.url, Date.now())
    // It may be another program now, so earlier approvals end.
    this.reset(id)
    await this.disconnect(id)
    this.changed()
    return (await this.list()).find((s) => s.id === id)!
  }

  /** Turns a ready-made server on or off. What it runs comes from Zorqel's own list, never from the window. */
  async usePreset({ presetId, enabled, option }: Payload<'mcp.usePreset'>): Promise<void> {
    const p = PRESETS.find((x) => x.id === presetId)
    if (!p) throw new Error('This tool server is not in the list.')
    let row = this.db.get('SELECT * FROM mcp_servers WHERE preset = ?', presetId)
    const folder = p.option?.kind === 'folder', value = folder ? option ?? row?.option ?? '' : ''
    if (enabled && folder && !statSync(value || '?', { throwIfNoEntry: false })?.isDirectory()) throw new Error('Please choose a folder that exists.')
    if (!row) {
      if (!enabled) return
      let name = p.name
      for (let i = 2; this.db.get('SELECT 1 FROM mcp_servers WHERE name = ? COLLATE NOCASE', name); i++) name = `${p.name} ${i}`
      this.db.run("INSERT INTO mcp_servers (id, name, transport, command, args, url, enabled, created_at, preset) VALUES (?, ?, ?, '', '[]', '', 0, ?, ?)", randomUUID(), name, p.needs === 'web' ? 'http' : 'stdio', Date.now(), presetId)
      row = this.db.get('SELECT * FROM mcp_servers WHERE preset = ?', presetId)!
    }
    // Another folder is another reach, so earlier approvals end.
    if (folder && value !== row.option) this.reset(row.id)
    this.db.run('UPDATE mcp_servers SET option = ? WHERE id = ?', value, row.id)
    if (p.option?.kind === 'token' && option) await this.vault.set(`mcp:${row.id}`, JSON.stringify({ Authorization: `Bearer ${option}` }))
    if (enabled && p.option?.kind === 'token' && !(await this.secrets(row.id)).Authorization) throw new Error(`Please enter the ${p.option.label}.`)
    await this.setEnabled(row.id, enabled)
  }

  /** Covers all tools of a server. "scope" is the chat or task that asks. */
  isAllowed(serverId: string, scope: string): boolean { return this.here.has(scope, serverId) || this.db.get('SELECT mode FROM mcp_servers WHERE id = ?', serverId)?.mode === 'always' }
  permit(serverId: string, mode: Permission, scope: string): void {
    this.here.set(scope, serverId, mode)
    this.db.run('UPDATE mcp_servers SET mode = ? WHERE id = ?', mode === 'always' ? 'always' : 'ask', serverId)
    this.changed()
  }
  private reset(serverId: string): void { this.db.run("UPDATE mcp_servers SET mode = 'ask' WHERE id = ?", serverId); this.here.drop(serverId) }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    this.db.run('UPDATE mcp_servers SET enabled = ? WHERE id = ?', enabled ? 1 : 0, id)
    await this.disconnect(id)
    const row = this.db.get('SELECT * FROM mcp_servers WHERE id = ?', id)
    if (enabled && row) await this.connect(row)
    else this.changed()
  }

  async remove(id: string): Promise<void> {
    await this.disconnect(id)
    this.vault.remove(`mcp:${id}`)
    this.db.run('DELETE FROM mcp_servers WHERE id = ?', id)
    this.changed()
  }

  tools(): BoundTool[] {
    const out: BoundTool[] = []
    const used = new Set<string>()
    for (const r of this.db.all('SELECT * FROM mcp_servers ORDER BY created_at')) {
      for (const t of this.live.get(r.id)?.tools ?? []) {
        // Providers allow only simple names of up to 64 characters.
        const base = `${r.name}__${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 58)
        let name = base
        for (let i = 2; used.has(name); i++) name = `${base}_${i}`
        used.add(name)
        out.push({
          name, description: t.description.slice(0, 4000), schema: t.schema, serverId: r.id, serverName: r.name, toolName: t.name, web: isWeb(r)
        })
      }
    }
    return out
  }

  async call(tool: BoundTool, args: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; failed: boolean; /** It may have run, although no answer came. */ unsure?: boolean }> {
    const client = this.live.get(tool.serverId)?.client
    if (!client) return { text: `The tool server "${tool.serverName}" is not connected.`, failed: true }
    try {
      const result = await client.callTool({ name: tool.toolName, arguments: args }, undefined, { signal, timeout: 120_000 })
      const parts = (result.content as { type: string; text?: string; resource?: { text?: string } }[] | undefined) ?? []
      let text = parts.map((p) => p.text ?? p.resource?.text ?? `[${p.type} content is not shown]`).join('\n')
      if (!text && result.structuredContent) text = JSON.stringify(result.structuredContent)
      const limit = 100_000
      if (text.length > limit) text = `${text.slice(0, limit)}\n[Zorqel cut this result: ${text.length - limit} more characters]`
      return { text: text || '(no output)', failed: !!result.isError }
    } catch (error) {
      // The server answers a call it refused with an error of its own. Without any answer, nobody knows what happened.
      const unsure = !(error instanceof McpError) || [ErrorCode.ConnectionClosed, ErrorCode.RequestTimeout].includes(error.code)
      return { text: (error as Error).message + (unsure ? '\nNo answer came, so it may have run anyway. Check the result before you try it again.' : ''), failed: true, ...(unsure ? { unsure } : {}) }
    }
  }

  async stopAll(): Promise<void> { await Promise.all([...this.live.keys()].map((id) => this.disconnect(id))) }

  private async secrets(id: string): Promise<Record<string, string>> {
    const saved = await this.vault.get(`mcp:${id}`)
    return saved ? JSON.parse(saved) : {}
  }

  private async connect(r: Row): Promise<void> {
    const live: Live = { client: null, state: 'connecting', error: null, tools: [] }
    this.live.set(r.id, live)
    this.changed()
    let secrets: Record<string, string> = {}
    try {
      secrets = await this.secrets(r.id)
      const client = new Client({ name: 'zorqel', version: this.version })
      const preset = r.preset ? PRESETS.find((p) => p.id === r.preset) : undefined
      if (r.preset && !preset) throw new Error('This version of Zorqel no longer offers this tool server.')
      const own = preset?.launch(r.option, this.data, this.toolFolder)
      const launch = own ?? (r.transport === 'stdio' ? { command: r.command as string, args: JSON.parse(r.args) as string[] } : { url: r.url as string })
      const transport = 'command' in launch
        // Only a short list of safe variables is passed on, never the whole environment.
        ? new StdioClientTransport({ command: launch.command, args: launch.args, env: { ...getDefaultEnvironment(), ...('env' in launch ? launch.env : {}), ...secrets }, stderr: 'ignore' })
        : new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: secrets }, fetch: this.fetch as never })
      live.client = client
      client.onclose = () => {
        if (this.live.get(r.id) !== live || live.state !== 'ready') return
        Object.assign(live, { client: null, state: 'error', error: 'The tool server stopped.', tools: [] })
        this.changed()
      }
      // The first start of a ready-made server downloads it.
      await client.connect(transport, { timeout: preset ? 300_000 : 60_000 })
      let cursor: string | undefined
      const tools: Live['tools'] = []
      do {
        const page = await client.listTools({ cursor }, { timeout: 30_000 })
        tools.push(...page.tools.map((t) => ({ name: t.name, description: t.description ?? '', schema: t.inputSchema as Record<string, unknown> })))
        cursor = page.nextCursor
      } while (cursor && tools.length < 500)
      if (this.live.get(r.id) !== live) { await client.close(); return }
      Object.assign(live, { state: 'ready', tools })
    } catch (error) {
      await live.client?.close().catch(() => {})
      let message = (error as Error).message
      for (const value of Object.values(secrets)) message = redact(message, value)
      Object.assign(live, { client: null, state: 'error', error: `Could not connect: ${message}` })
    }
    this.changed()
  }

  private async disconnect(id: string): Promise<void> {
    const live = this.live.get(id)
    this.live.delete(id)
    await live?.client?.close().catch(() => {})
  }
}

/** Its tools send what the model writes to a server outside the user's network. */
const isWeb = (r: Row): boolean => PRESETS.some((p) => p.id === r.preset && p.needs === 'web') || (r.transport === 'http' && !r.preset && !isLocalAddress(r.url))
