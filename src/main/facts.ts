import type { ProviderType, Tri } from '../shared/types'
import type { FetchLike } from './providers/common'

/** What models.dev knows about one model. null means it does not say. */
export interface Facts { tools: Tri; images: Tri; reasoning: Tri; contextSize: number | null; maxOutput: number | null; priceIn: number | null; priceOut: number | null; retired: boolean }

const SOURCE = 'https://models.dev/api.json'
const HOUR = 3_600_000
/** The provider's name there, by address, so a "custom" connection to a known provider works too. */
const HOSTS: [string, string][] = [
  ['api.anthropic.com', 'anthropic'], ['api.openai.com', 'openai'], ['generativelanguage.googleapis.com', 'google'], ['api.deepseek.com', 'deepseek'], ['api.mistral.ai', 'mistral'], ['openrouter.ai', 'openrouter'],
  ['api.x.ai', 'xai'], ['api.groq.com', 'groq'], ['api.together.xyz', 'togetherai'], ['api.together.ai', 'togetherai'], ['api.fireworks.ai', 'fireworks-ai'], ['api.cerebras.ai', 'cerebras'], ['api.moonshot.ai', 'moonshotai'], ['api.z.ai', 'zai']
]
export const factsProvider = (baseUrl: string, _type?: ProviderType): string | null => { try { const host = new URL(baseUrl).hostname; return HOSTS.find(([h]) => h === host)?.[1] ?? null } catch { return null } }

/**
 * Most providers do not say in their own model list what a model costs or can do. models.dev is an open list (MIT licence) that does.
 * Only the whole public list is fetched, and only when the user loads the models of a cloud provider. Nothing about the user is sent.
 */
export class ModelFacts {
  private loaded: { at: number; providers: Promise<Map<string, Map<string, Facts>>> } | null = null
  constructor(private fetch: FetchLike, private now: () => number = Date.now) {}

  async of(provider: string): Promise<Map<string, Facts>> {
    if (!this.loaded || this.now() - this.loaded.at > HOUR) {
      const providers = this.load()
      this.loaded = { at: this.now(), providers }
      providers.catch(() => { this.loaded = null })
    }
    return (await this.loaded.providers).get(provider) ?? new Map()
  }

  private async load(): Promise<Map<string, Map<string, Facts>>> {
    const response = await this.fetch(SOURCE, { signal: AbortSignal.timeout(20_000), redirect: 'error' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const all = (await response.json()) as Record<string, { models?: Record<string, any> }>
    return new Map([...new Set(HOSTS.map(([, p]) => p))].map((p) => [p, new Map(Object.entries(all[p]?.models ?? {}).map(([id, m]) => [id, read(m)]))]))
  }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
const yes = (v: unknown): Tri => (v === true ? 'yes' : v === false ? 'no' : 'unknown')
function read(m: any): Facts {
  const input = m?.modalities?.input
  return {
    tools: yes(m?.tool_call), images: Array.isArray(input) ? (input.includes('image') ? 'yes' : 'no') : 'unknown', reasoning: yes(m?.reasoning),
    contextSize: num(m?.limit?.context) || null, maxOutput: num(m?.limit?.output) || null, priceIn: num(m?.cost?.input), priceOut: num(m?.cost?.output), retired: m?.status === 'deprecated'
  }
}

/** The same model without its date, for lists that name only one of the two. */
export const findFacts = (facts: Map<string, Facts>, id: string): Facts | undefined => facts.get(id) ?? facts.get(id.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, ''))
