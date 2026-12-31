import type { ServerInfo } from '../shared/setup'
import { redact, type FetchLike, type Route } from './providers/common'

const size = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)

/** Servers that Zorqel treats in a special way. */
export type ServerKind = 'llama' | 'strata' | null

/**
 * The context a server on the user's own hardware really gives a model. It depends on how the server was started,
 * so it is read from the running server and not from what the model could do. null when the server does not say.
 */
export async function servedContext(route: Pick<Route, 'baseUrl' | 'apiKey' | 'modelId'>, fetch: FetchLike, timeoutMs = 3000): Promise<{ context: number | null; kind: ServerKind }> {
  const base = route.baseUrl.replace(/\/+$/, ''), root = base.replace(/\/v1$/, ''), id = route.modelId
  const get = async (url: string): Promise<any> => {
    try {
      const r = await fetch(url, { headers: route.apiKey ? { authorization: `Bearer ${route.apiKey}` } : {}, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
      return r.ok ? await r.json() : null
    } catch { return null }
  }
  const list = (v: any): any[] => (Array.isArray(v) ? v : [])
  const [models, props, studio, studioOld, ollama] = await Promise.all([
    get(`${base}/models`),
    // llama.cpp. Without autoload=false, asking would load the model.
    get(`${root}/props?model=${encodeURIComponent(id)}&autoload=false`),
    get(`${root}/api/v1/models`), get(`${root}/api/v0/models`), get(`${root}/api/ps`)
  ])
  const listed = list(models?.data).find((m) => m?.id === id)
  const loaded = list(studio?.models).flatMap((m) => list(m?.loaded_instances).map((i) => ({ key: m.key, id: i?.id, context: i?.config?.context_length }))).find((i) => i.id === id || i.key === id)
  const running = list(ollama?.models).find((m) => [m?.name, m?.model].some((n) => n === id || n === `${id}:latest`))
  const context = size(props?.default_generation_settings?.n_ctx) // llama.cpp
    ?? size(loaded?.context) ?? size(list(studioOld?.data).find((m) => m?.id === id)?.loaded_context_length) // LM Studio
    ?? size(running?.context_length) // Ollama
    ?? size(listed?.context_length) ?? size(listed?.meta?.n_ctx) ?? size(listed?.max_model_len) // llama.cpp without /props, vLLM and others
  // Strata describes itself like llama.cpp, but cannot do everything that llama.cpp can.
  const build = props?.build_info
  return { context, kind: typeof build !== 'string' ? null : /^Strata\b/i.test(build) ? 'strata' : 'llama' }
}

/** Ends the thinking of a reply that is being written. The model then answers from what it has thought so far. Only llama.cpp can do this. */
export async function endThinking(route: Pick<Route, 'baseUrl' | 'apiKey' | 'modelId'>, id: string, fetch: FetchLike): Promise<boolean> {
  try {
    const r = await fetch(`${route.baseUrl.replace(/\/+$/, '')}/chat/completions/control`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(route.apiKey) }, body: JSON.stringify({ id, action: 'reasoning_end', model: route.modelId }), signal: AbortSignal.timeout(10_000), redirect: 'error' })
    return r.ok && ((await r.json()) as { success?: unknown }).success === true
  } catch { return false }
}

type Target = Pick<Route, 'baseUrl' | 'apiKey' | 'modelId'>
const rootOf = (baseUrl: string) => baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')
const auth = (key: string | null): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {})
/** Names in llama.cpp's answers, and how Zorqel calls them. */
const SHOWN: [string, string][] = [['temperature', 'Temperature'], ['top_p', 'Top P'], ['top_k', 'Top K'], ['min_p', 'Min P'], ['presence_penalty', 'Presence penalty'], ['repeat_penalty', 'Repeat penalty'], ['max_tokens', 'Maximum output'], ['reasoning_format', 'Reasoning format']]
const word = (v: unknown): string | null => (typeof v === 'number' ? (v === -1 ? 'no limit' : String(Number(v.toFixed(4)))) : typeof v === 'string' && v ? v.slice(0, 100) : null)

/** Reads llama.cpp's /props and /slots. Nothing here can change the server, load a model or wake a sleeping one. */
export async function serverInfo(route: Target, fetch: FetchLike, timeoutMs = 5000): Promise<ServerInfo> {
  const problems: string[] = [], query = `?model=${encodeURIComponent(route.modelId)}&autoload=false`
  const get = async (page: string): Promise<any> => {
    try {
      const r = await fetch(`${rootOf(route.baseUrl)}${page}${query}`, { headers: auth(route.apiKey), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
      if (r.ok) return await r.json()
      problems.push(`${page} is not available: ${r.status === 401 || r.status === 403 ? 'the server did not accept the API key' : r.status === 404 || r.status === 501 ? 'the server does not offer it, or it is turned off' : `HTTP ${r.status}`}.`)
    } catch (e) { problems.push(`${page} could not be read: ${(e as Error).name === 'TimeoutError' ? 'the server did not answer in time' : (e as Error) instanceof SyntaxError ? 'the answer was not in the expected form' : redact((e as Error).message, route.apiKey)}.`) }
    return null
  }
  const props = await get('/props'), sleeping = typeof props?.is_sleeping === 'boolean' ? props.is_sleeping : null
  if (sleeping) problems.push('/slots was not read, because that would wake the sleeping model.')
  // Another Zorqel has a monitor instead.
  const shared = /shared by Zorqel/.test(String(props?.build_info))
  const answer = sleeping || shared ? null : await get('/slots'), slots: any[] | null = Array.isArray(answer) ? answer : null
  const start = props?.default_generation_settings, params = start?.params ?? start
  // A slot shows the values of its last request. Its prompt is never read.
  const used = slots?.filter((s) => s?.params).sort((a, b) => Number(!!b.is_processing) - Number(!!a.is_processing) || (b.id_task ?? -1) - (a.id_task ?? -1))[0]
  const last = used && (used.id_task ?? -1) >= 0 ? used.params : null
  const levels = props?.chat_template_caps?.reasoning_effort_levels
  return {
    model: typeof props?.model_path === 'string' ? props.model_path.split(/[\\/]/).pop() : typeof props?.model_alias === 'string' ? props.model_alias : null,
    context: size(start?.n_ctx) ?? size(slots?.[0]?.n_ctx), build: typeof props?.build_info === 'string' ? props.build_info : null, sleeping,
    slots: { total: size(props?.total_slots) ?? slots?.length ?? null, busy: slots ? slots.filter((s) => s?.is_processing).length : null },
    levels: Array.isArray(levels) ? levels.filter((l) => typeof l === 'string').slice(0, 12) : [],
    settings: SHOWN.map(([key, name]) => ({ name, start: word(params?.[key]), last: word(last?.[key]) })).filter((s) => s.start !== null || s.last !== null), problems
  }
}

/** An exact count from llama.cpp. null when the server cannot say without loading the model. */
export async function countTokens(route: Target, text: string, fetch: FetchLike, timeoutMs = 4000): Promise<number | null> {
  const root = rootOf(route.baseUrl), signal = AbortSignal.timeout(timeoutMs)
  try {
    const props = await fetch(`${root}/props?model=${encodeURIComponent(route.modelId)}&autoload=false`, { headers: auth(route.apiKey), signal, redirect: 'error' })
    if (!props.ok || ((await props.json()) as any)?.is_sleeping) return null
    const r = await fetch(`${root}/tokenize`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(route.apiKey) }, body: JSON.stringify({ model: route.modelId, content: text }), signal, redirect: 'error' })
    const { tokens } = (r.ok ? await r.json() : {}) as { tokens?: unknown }
    return Array.isArray(tokens) ? tokens.length : null
  } catch { return null }
}
