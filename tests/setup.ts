import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Chats } from '../src/main/chats'
import { Connections } from '../src/main/connections'
import { Db } from '../src/main/db'
import { Gateway } from '../src/main/gateway'
import { McpManager } from '../src/main/mcp'
import type { Timeouts } from '../src/main/providers/common'
import { Vault, type Cipher } from '../src/main/vault'
import type { AppEvent, Message, ProviderType } from '../src/shared/types'

/** Not real encryption. It only makes plain text absent from files, so tests can look for leaks. */
export const cipher: Cipher = {
  encrypt: async (t) => Buffer.from([...Buffer.from(t)].map((b) => b ^ 0x5a)),
  decrypt: async (d) => ({ text: Buffer.from([...d].map((b) => b ^ 0x5a)).toString(), renew: false })
}

export function makeApp(options: { dir?: string; timeouts?: Timeouts; fetch?: typeof fetch } = {}) {
  const dir = options.dir ?? mkdtempSync(path.join(tmpdir(), 'zorqel-test-'))
  const db = new Db(path.join(dir, 'zorqel.db'))
  const vault = new Vault(path.join(dir, 'keys.json'), cipher)
  const events: AppEvent[] = []
  const listeners = new Set<(e: AppEvent) => void>()
  const emit = (e: AppEvent) => { events.push(e); for (const l of [...listeners]) l(e) }
  const web = options.fetch ?? fetch
  const connections = new Connections(db, vault, web)
  const mcp = new McpManager(db, vault, '0', () => {}, fetch)
  const gateway = new Gateway(connections, web, options.timeouts)
  const chats = new Chats(db, connections, gateway, mcp, emit)
  const waitFor = async (check: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('Timed out waiting'); await new Promise((r) => setTimeout(r, 5)) } }
  return {
    dir, db, vault, connections, mcp, gateway, chats, events, waitFor,
    onEvent: (l: (e: AppEvent) => void) => { listeners.add(l) },
    /** Adds a connection and returns the reference of one of its models. */
    async connect(url: string, model: string, type: ProviderType = 'custom', apiKey?: string) {
      const c = await connections.save({ name: `${type} test`, type: 'custom', baseUrl: url, apiKey })
      // Real providers require https, so tests set the type directly.
      db.run('UPDATE connections SET type = ? WHERE id = ?', type, c.id)
      const r = await connections.refreshModels(c.id)
      if (!r.ok) throw new Error(r.message)
      return connections.models().find((m) => m.connectionId === c.id && m.modelId === model)!.id
    },
    async say(chatId: string, modelRef: string, text: string, attachmentIds: string[] = []): Promise<Message> {
      chats.send({ chatId, text, attachmentIds, modelRef })
      await waitFor(() => !chats.isRunning(chatId))
      return chats.messages(chatId).at(-1)!
    },
    async close(remove = true) { chats.stopAll(); await mcp.stopAll(); await new Promise((r) => setTimeout(r, 30)); db.close(); if (remove) rmSync(dir, { recursive: true, force: true }) }
  }
}
export type TestApp = ReturnType<typeof makeApp>
