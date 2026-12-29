import type { Usage } from '../shared/types'

/** US dollars per million tokens, from official price pages on 2026-12-27. Routes not listed are "unknown". */
const ANTHROPIC: Record<string, [number, number]> = {
  'claude-fable-5-2': [8, 40], 'claude-fable-5-1': [10, 50], 'claude-fable-5': [10, 50],
  'claude-opus-5-6': [4, 20], 'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25], 'claude-opus-4-7': [5, 25], 'claude-opus-4-6': [5, 25],
  'claude-sonnet-5-6': [2, 10], 'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10], 'claude-sonnet-4-6': [3, 15], 'claude-haiku-4-5': [1, 5]
}
/** DeepSeek halves its price outside peak hours. The peak price is used, so estimates are never too low. */
const DEEPSEEK: Record<string, [number, number]> = { 'deepseek-flash': [0.3, 1.2], 'deepseek-v4-pro': [1.32, 3.96] }

/** From Google's price page, standard paid tier. */
const GEMINI: Record<string, [number, number]> = { 'gemini-4-carbon': [4, 20], 'gemini-4-neon': [3, 15], 'gemini-helium': [1.5, 7.5], 'gemini-4-hydrogen': [1.5, 7.5] }

export function builtInPrice(baseUrl: string, modelId: string): [number, number] | null {
  let host = ''
  try { host = new URL(baseUrl).hostname } catch { return null }
  if (host === 'api.anthropic.com') return ANTHROPIC[modelId] ?? null
  if (host === 'generativelanguage.googleapis.com') return GEMINI[modelId] ?? null
  if (host === 'api.deepseek.com') return DEEPSEEK[modelId] ?? null
  return null
}

export function estimateCost(usage: Omit<Usage, 'cost'>, priceIn: number | null, priceOut: number | null): number | null {
  if (priceIn === null || priceOut === null || usage.input === null || usage.output === null) return null
  // Cached input is billed differently by each provider; these are common rates and the result is only an estimate.
  const input = usage.input + (usage.cacheRead ?? 0) * 0.1 + (usage.cacheWrite ?? 0) * 1.25
  return (input * priceIn + usage.output * priceOut) / 1_000_000
}
