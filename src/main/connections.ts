import { randomUUID } from 'node:crypto'
import type { Payload } from '../shared/ipc'
import { BUILT_IN, type Connection, type Model, type Monitor, type TestResult, type Tri } from '../shared/types'
import type { Db, Row } from './db'
import { factsProvider, findFacts, ModelFacts, type Facts } from './facts'
import { isLocalAddress } from '../shared/network'
import { estimateTokens, NO_SETUP, type ModelSetup, type ServerInfo } from '../shared/setup'
import { builtInPrice } from './prices'
import { hiddenReasons } from './relevance'
import { anthropicAdapter } from './providers/anthropic'
import { httpError, ModelError, networkError, type Adapter, type FetchLike, type Route } from './providers/common'
import { openaiAdapter } from './providers/openai'
import { countTokens, serverInfo, servedContext, type ServerKind } from './served'
import { MONITOR } from './strata/monitor'
import type { Vault } from './vault'

export const adapterFor = (type: Connection['type']): Adapter => (type === 'anthropic' ? anthropicAdapter : openaiAdapter)

interface Address { baseUrl: string; apiKey: string }
export interface BuiltIn {
  /** Where it answers now, or null while it is not loaded. The key is only in memory. */
  address(): Address | null
  /** Loads it when it unloaded itself. */
  reach(): Promise<Address>
  /** It stays loaded until the returned function is called. */
  use(): () => void
  /** Never loads it. */
  monitor(): Promise<Monitor>
  /** The name in the list of the one in use. Several can be installed. */
  modelId(): string | null
}

export class Connections {
  private facts: ModelFacts
  /** Which models a running llama.cpp or Strata offers. Read again before every task. */
  private kinds = new Map<string, ServerKind>()
  /** Servers without a monitor, and until when they are not asked again. */
  private without = new Map<string, number>()
  /** The model that Zorqel runs itself. */
  builtIn: BuiltIn | null = null
  /** Called when the server of a model reports another context size. */
  onChange: () => void = () => {}
  constructor(private db: Db, private vault: Vault, private fetch: FetchLike) { this.facts = new ModelFacts(fetch) }

  list(): Connection[] { return this.db.all('SELECT * FROM connections ORDER BY created_at').map((r) => this.toConnection(r)) }

  async save(input: Payload<'connections.save'>): Promise<Connection> {
    const url = checkUrl(input.baseUrl, input.type !== 'custom')
    if (input.id === BUILT_IN) throw new Error('Zorqel sets up the built-in model itself.')
    const old = input.id ? this.row(input.id) : undefined
    const id = old?.id ?? randomUUID()
    // Built-in providers are always cloud. For another address on the internet, only the user can know.
    const own = input.type !== 'custom' ? null : input.own !== undefined ? Number(input.own) : old && new URL(old.base_url).origin === new URL(url).origin ? old.own : null
    const moved = old && (new URL(old.base_url).origin !== new URL(url).origin || old.type !== input.type)
    // A saved key must not be sent to a different server just because the address was edited.
    if (moved && this.vault.has(`connection:${id}`) && input.apiKey === undefined)
      throw new Error('The address points to a different server. Please enter the API key again, or clear it.')
    if (input.apiKey) await this.vault.set(`connection:${id}`, input.apiKey.trim())
    else if (input.apiKey === '') this.vault.remove(`connection:${id}`)
    // Confirmed for one address only.
    const vpn = Number(input.vpn ?? (!!old && !moved && !!old.vpn)), first = input.firstSeconds === undefined ? old?.first_seconds ?? null : input.firstSeconds, idle = input.idleSeconds === undefined ? old?.idle_seconds ?? null : input.idleSeconds
    this.db.transaction(() => {
      if (old) this.db.run('UPDATE connections SET name = ?, type = ?, base_url = ?, own = ?, vpn = ?, first_seconds = ?, idle_seconds = ? WHERE id = ?', input.name, input.type, url, own, vpn, first, idle, id)
      else this.db.run('INSERT INTO connections (id, name, type, base_url, created_at, own, vpn, first_seconds, idle_seconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, input.name, input.type, url, Date.now(), own, vpn, first, idle)
      // Permission belongs to the access route, so a new address starts again from the default.
      if (moved) this.db.run('DELETE FROM models WHERE connection_id = ?', id)
    })
    return this.toConnection(this.row(id))
  }

  remove(id: string): void {
    if (id === BUILT_IN) throw new Error('Zorqel sets up the built-in model itself.')
    this.vault.remove(`connection:${id}`)
    this.db.run('DELETE FROM connections WHERE id = ?', id)
  }

  /** Lists the built-in model, or takes it out when it was deleted. What the user set for it stays while it is only stopped. */
  async showBuiltIn(on: boolean, gone?: string | null): Promise<void> {
    if (gone) { this.db.run('DELETE FROM models WHERE connection_id = ? AND model_id = ?', BUILT_IN, gone); return }
    if (!on) { this.db.run('DELETE FROM connections WHERE id = ?', BUILT_IN); return }
    // The address is only a stand-in. The real one is new for each start.
    this.db.run('INSERT OR IGNORE INTO connections (id, name, type, base_url, created_at) VALUES (?, ?, ?, ?, ?)', BUILT_IN, 'Built-in model', 'custom', 'http://127.0.0.1:1/v1', Date.now())
    const found = await this.refreshModels(BUILT_IN)
    if (!found.ok) throw new Error(found.message)
  }

  async test(id: string): Promise<TestResult> {
    try {
      const began = performance.now(), found = await this.fetchModels(id), ms = Math.max(1, Math.round(performance.now() - began))
      return { ok: true, message: `Connected. ${found.length} ${found.length === 1 ? 'model' : 'models'} available. The server answered in ${ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`}.`, modelCount: found.length, ms }
    } catch (error) { return failed(error) }
  }

  async refreshModels(id: string): Promise<TestResult> {
    try {
      const { base_url } = this.row(id)
      const found = await this.fetchModels(id)
      // Prices and abilities are an extra. Without them the list still works.
      const provider = factsProvider(base_url)
      let facts = new Map<string, Facts>(), missing = false
      if (provider) try { facts = await this.facts.of(provider) } catch { missing = true }
      this.db.transaction(() => {
        const keep = new Set(found.map((m) => m.modelId))
        for (const m of this.db.all("SELECT id, model_id FROM models WHERE connection_id = ? AND source = 'fetched'", id))
          // The engine names only the model that is loaded. Others can be installed too.
          if (!keep.has(m.model_id) && id !== BUILT_IN) this.db.run('DELETE FROM models WHERE id = ?', m.id)
        for (const m of found) {
          const f = findFacts(facts, m.modelId), own = builtInPrice(base_url, m.modelId)
          const listed: [number, number] | null = f && f.priceIn !== null && f.priceOut !== null ? [f.priceIn, f.priceOut] : null
          // DeepSeek costs twice as much at busy hours. The built-in price is that one, so limits stay safe.
          const known = listed && own && provider === 'deepseek' && own[1] > listed[1] ? own : listed ?? own
          const priceIn = m.priceIn ?? known?.[0] ?? null
          const priceOut = m.priceOut ?? known?.[1] ?? null
          const source = m.priceIn !== null ? 'provider' : !known ? null : known === own ? 'built-in' : 'models.dev'
          const pick = (said: Tri, other?: Tri): Tri => (said !== 'unknown' ? said : other ?? 'unknown')
          // Values the user edited are kept; "unknown" from the server never replaces a known value.
          this.db.run(
            `INSERT INTO models (id, connection_id, model_id, name, source, streaming, tools, images, reasoning, context_size, max_output, price_in, price_out, price_source, hint)
             VALUES (?, ?, ?, ?, 'fetched', 'unknown', ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (connection_id, model_id) DO UPDATE SET name = excluded.name, hint = excluded.hint,
               tools = CASE WHEN user_edited OR excluded.tools = 'unknown' THEN tools ELSE excluded.tools END,
               images = CASE WHEN user_edited OR excluded.images = 'unknown' THEN images ELSE excluded.images END,
               reasoning = CASE WHEN user_edited OR excluded.reasoning = 'unknown' THEN reasoning ELSE excluded.reasoning END,
               context_size = CASE WHEN user_edited THEN context_size ELSE coalesce(excluded.context_size, context_size) END,
               max_output = coalesce(excluded.max_output, max_output),
               price_in = CASE WHEN price_source = 'user' THEN price_in ELSE excluded.price_in END,
               price_out = CASE WHEN price_source = 'user' THEN price_out ELSE excluded.price_out END,
               price_source = CASE WHEN price_source = 'user' THEN 'user' ELSE excluded.price_source END`,
            randomUUID(), id, m.modelId, m.name || m.modelId, pick(m.tools, f?.tools), pick(m.images, f?.images), pick(m.reasoning, f?.reasoning), m.contextSize ?? f?.contextSize ?? null, m.maxOutput ?? f?.maxOutput ?? null, priceIn, priceOut, source, m.hint ?? (f?.retired ? 'old' : null)
          )
        }
      })
      return { ok: true, message: `Found ${found.length} ${found.length === 1 ? 'model' : 'models'}.${missing ? ' Prices and abilities could not be loaded from models.dev, so some may be unknown.' : ''}`, modelCount: found.length }
    } catch (error) { return failed(error) }
  }

  /** All models, each with the reason why it is left out of the lists. */
  models(): Model[] {
    const rows = this.db.all(`${MODEL_SQL} ORDER BY c.created_at, coalesce(m.alias, m.name) COLLATE NOCASE`), lists = new Map<string, Row[]>()
    for (const r of rows) lists.set(r.connection_id, [...(lists.get(r.connection_id) ?? []), r])
    const reasons = new Map([...lists].map(([id, list]) => [id, hiddenReasons(isOwn(list[0]!.c_type, list[0]!.base_url, list[0]!.c_own) ? 'custom' : list[0]!.c_type, list.map((r) => ({ modelId: r.model_id, hint: r.hint, manual: r.source === 'manual' })))]))
    const inUse = this.builtIn?.modelId()
    return rows.map((r) => ({ ...toModel(r), hidden: inUse && r.connection_id === BUILT_IN && r.model_id !== inUse ? 'unused' as const : r.show === null ? reasons.get(r.connection_id)!.get(r.model_id) ?? null : r.show ? null : 'user' }))
  }
  /** Earlier chats and tasks show the new name too. The provider still gets the real one. */
  rename({ id, alias }: Payload<'models.rename'>): void {
    this.db.transaction(() => {
      this.db.run('UPDATE models SET alias = ? WHERE id = ?', alias, id)
      const { name } = this.model(id)
      this.db.run('UPDATE messages SET model_label = ? WHERE model_ref = ?', name, id)
      this.db.run('UPDATE tasks SET model_label = ? WHERE model_ref = ?', name, id)
    })
  }
  /** The built-in model that is in use. */
  builtInModel(): Model | undefined { const inUse = this.builtIn?.modelId(), all = this.models().filter((m) => m.connectionId === BUILT_IN); return inUse ? all.find((m) => m.modelId === inUse) : all[0] }
  show(input: Payload<'models.show'>): void { this.db.run('UPDATE models SET show = ? WHERE id = ?', input.show === null ? null : input.show ? 1 : 0, input.id) }
  model(id: string): Model {
    const row = this.db.get(`${MODEL_SQL} WHERE m.id = ?`, id)
    if (!row) throw new ModelError('not_found', 'This model is no longer in your connections. Choose another one.')
    return toModel(row)
  }

  /** Asks the user's own server how much context it gives this model now. That can change each time the server loads it. */
  async readContext(modelRef: string): Promise<void> {
    const model = this.model(modelRef)
    if (!model.own || (model.connectionId === BUILT_IN && !this.builtIn?.address())) return
    const { context: live, kind } = await servedContext(await this.route(modelRef), this.fetch)
    this.kinds.set(modelRef, kind)
    if (live === null || (model.contextLive && live === model.contextSize) || !this.db.raw.isOpen) return
    this.db.run('UPDATE models SET live_context = ? WHERE id = ?', live, modelRef)
    this.onChange()
  }

  /** Saved by connection and model name, so it stays when the server is off or leaves the model out for a while. */
  setSetup(id: string, setup: ModelSetup): void {
    const m = this.model(id)
    if (JSON.stringify(setup) === JSON.stringify(NO_SETUP)) this.db.run('DELETE FROM model_setup WHERE connection_id = ? AND model_id = ?', m.connectionId, m.modelId)
    else this.db.run('INSERT OR REPLACE INTO model_setup VALUES (?, ?, ?)', m.connectionId, m.modelId, JSON.stringify(setup))
  }

  async server(id: string): Promise<ServerInfo> {
    if (!this.model(id).own) throw new Error('This is only available for your own servers.')
    return serverInfo(await this.route(id), this.fetch)
  }
  /** Of the built-in model, or of one that another Zorqel shares. null: this server has none. Cloud providers are never asked. */
  async monitor(id: string): Promise<Monitor | null> {
    const m = this.model(id)
    if (m.connectionId === BUILT_IN) return this.builtIn?.monitor() ?? null
    if (!m.own) return null
    const { baseUrl, apiKey } = await this.route(id)
    if ((this.without.get(baseUrl) ?? 0) > Date.now()) return null
    let r: Response
    try { r = await this.fetch(`${baseUrl.replace(/\/+$/, '')}/monitor`, { headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(8000), redirect: 'error' }) } catch (e) { throw networkError(e, apiKey, false, true) }
    if (r.status === 401 || r.status === 403 || r.status >= 502) throw httpError(r.status, await r.text().catch(() => ''), r.headers, apiKey, true)
    const said = r.ok ? MONITOR.safeParse(await r.json().catch(() => null)) : null
    if (said?.success) return said.data
    this.without.set(baseUrl, Date.now() + 60_000)
    return null
  }
  async tokens(id: string, text: string): Promise<{ count: number; exact: boolean }> {
    const exact = text && this.model(id).own ? await this.route(id).then((r) => countTokens(r, text, this.fetch), () => null) : null
    return { count: exact ?? estimateTokens(text), exact: exact !== null }
  }

  addModel(input: Payload<'models.add'>): Model {
    const connection = this.row(input.connectionId)
    if (this.db.get('SELECT 1 FROM models WHERE connection_id = ? AND model_id = ?', input.connectionId, input.modelId)) throw new Error('This model is already in the list.')
    const id = randomUUID()
    const price = builtInPrice(connection.base_url, input.modelId)
    this.db.run('INSERT INTO models (id, connection_id, model_id, name, source, price_in, price_out, price_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, input.connectionId, input.modelId, input.modelId, 'manual', price?.[0] ?? null, price?.[1] ?? null, price ? 'built-in' : null)
    return this.model(id)
  }

  updateModel(input: Payload<'models.update'>): Model {
    const old = this.model(input.id)
    const priceSource = input.priceIn === old.priceIn && input.priceOut === old.priceOut ? old.priceSource : input.priceIn === null && input.priceOut === null ? null : 'user'
    this.db.run('UPDATE models SET tools = ?, images = ?, reasoning = ?, context_size = ?, price_in = ?, price_out = ?, price_source = ?, user_edited = 1 WHERE id = ?',
      input.tools, input.images, input.reasoning, input.contextSize, input.priceIn, input.priceOut, priceSource, input.id)
    return this.model(input.id)
  }

  setDetected(id: string, found: { streaming?: Tri; tools?: Tri; images?: Tri; reasoning?: Tri }): Model {
    for (const key of ['streaming', 'tools', 'images', 'reasoning'] as const) if (found[key]) this.db.run(`UPDATE models SET ${key} = ? WHERE id = ?`, found[key], id)
    return this.model(id)
  }

  removeModel(id: string): void { this.db.run('DELETE FROM models WHERE id = ?', id) }

  /** The built-in model does not unload before the returned function is called. */
  use(modelRef: string): () => void { return (this.model(modelRef).connectionId === BUILT_IN && this.builtIn?.use()) || (() => {}) }
  /** Loads the built-in model before a task, so its real context size is known. */
  async wake(modelRef: string, signal: AbortSignal): Promise<void> { if (this.model(modelRef).connectionId === BUILT_IN) await this.route(modelRef, signal) }

  /** `call`: a model call follows, so the built-in model loads for it if needed. Only looking never loads it. */
  async route(modelRef: string, call?: AbortSignal): Promise<Route> {
    const model = this.model(modelRef)
    const c = this.row(model.connectionId), inUse = c.id === BUILT_IN ? this.builtIn?.modelId() : null
    if (inUse && inUse !== model.modelId) throw new ModelError('offline', `${model.name} is not in use now, because only one built-in model can be loaded. Choose another model here, or use this one in Settings, under Models.`)
    const kind = c.id === BUILT_IN ? 'strata' : this.kinds.get(modelRef)
    return { type: c.type, ...(await this.access(c, call)), modelId: model.modelId, maxOutput: model.maxOutput, reasoning: model.reasoning, own: model.own, llama: kind === 'llama', strata: kind === 'strata', timeouts: { ...(c.first_seconds ? { firstMs: c.first_seconds * 1000 } : {}), ...(c.idle_seconds ? { idleMs: c.idle_seconds * 1000 } : {}) } }
  }

  private async access(c: Row, call?: AbortSignal): Promise<{ baseUrl: string; apiKey: string | null }> {
    if (c.id !== BUILT_IN) return { baseUrl: c.base_url, apiKey: await this.vault.get(`connection:${c.id}`) }
    const live = this.builtIn?.address()
    if (live) return live
    if (!call || !this.builtIn) throw new ModelError('offline', 'The built-in model is not loaded now.')
    call.throwIfAborted()
    let stop = () => {}
    // Who asked can stop waiting. The model goes on loading for the next message.
    const stopped = new Promise<never>((_, reject) => { stop = () => reject(call.reason); call.addEventListener('abort', stop, { once: true }) })
    try { return await Promise.race([this.builtIn.reach(), stopped]) } catch (e) { throw call.aborted ? e : new ModelError('offline', (e as Error).message) } finally { call.removeEventListener('abort', stop) }
  }

  private async fetchModels(id: string) {
    const c = this.row(id)
    return adapterFor(c.type).listModels({ type: c.type, ...(await this.access(c)), maxOutput: null, reasoning: 'unknown', own: isOwn(c.type, c.base_url, c.own) }, AbortSignal.timeout(20_000), this.fetch)
  }

  private row(id: string): Row {
    const row = this.db.get('SELECT * FROM connections WHERE id = ?', id)
    if (!row) throw new Error('This connection no longer exists.')
    return row
  }

  private toConnection(r: Row): Connection { return { id: r.id, name: r.name, type: r.type, baseUrl: r.base_url, hasKey: this.vault.has(`connection:${r.id}`), own: isOwn(r.type, r.base_url, r.own), vpn: !!r.vpn, firstSeconds: r.first_seconds, idleSeconds: r.idle_seconds } }
}

const MODEL_SQL = `SELECT m.*, c.base_url, c.type c_type, c.own c_own, s.body setup FROM models m JOIN connections c ON c.id = m.connection_id LEFT JOIN model_setup s ON s.connection_id = m.connection_id AND s.model_id = m.model_id`

const isOwn = (type: string, baseUrl: string, own: number | null): boolean => isLocalAddress(baseUrl) || (type === 'custom' && own === 1)

function toModel(r: Row): Model {
  const own = isOwn(r.c_type, r.base_url, r.c_own)
  return {
    id: r.id, connectionId: r.connection_id, modelId: r.model_id, name: r.alias ?? r.name, alias: r.alias, source: r.source,
    streaming: r.streaming, tools: r.tools, images: r.images, reasoning: r.reasoning,
    contextSize: own ? r.live_context ?? r.context_size : r.context_size, contextLive: own && r.live_context !== null, own, maxOutput: r.max_output, priceIn: r.price_in, priceOut: r.price_out, priceSource: r.price_source,
    hidden: null, show: r.show === null ? null : !!r.show, setup: r.setup ? { ...NO_SETUP, ...JSON.parse(r.setup) } : NO_SETUP
  }
}

function checkUrl(value: string, needsHttps: boolean): string {
  let url: URL
  try { url = new URL(value) } catch { throw new Error('The base URL is not valid. Example: http://192.168.1.20:8080/v1') }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The base URL must start with http:// or https://')
  if (needsHttps && url.protocol !== 'https:') throw new Error('Cloud providers must use https:// so your key is not sent unprotected.')
  if (url.username || url.password) throw new Error('Put the key in the API key field, not in the address.')
  if (url.search || url.hash) throw new Error('The base URL must not contain "?" or "#".')
  return url.toString().replace(/\/+$/, '')
}

const failed = (error: unknown): TestResult => ({ ok: false, message: error instanceof ModelError ? error.message + (error.detail ? `\n${error.detail}` : '') : (error as Error).message })
