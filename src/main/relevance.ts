import type { HiddenReason, ProviderType } from '../shared/types'

/** Models that do something else than hold a written conversation. The names follow the providers' own lists. */
const OTHER_USE = /embed|rerank|moderation|guard|whisper|transcri|translat|(^|[-/_])(tts|stt|asr|ocr|aqa|live|realtime|audio|voice|speech|voxtral|music|lyria|image|imagen|imagine|images|video|veo|sora|dall-e|robotics|computer-use|decision|cyber|daybreak|healthcare|customtools|search-preview|search-api|deep-research|antigravity)([-/_.:\d]|$)|nano-banana|gemini-omni/i
/** On a private server the user chose the models, so only the clear cases are left out. */
const OTHER_USE_LOCAL = /(^|[-/_])(embed(ding)?s?|rerank(er)?|whisper|tts|stt)([-/_.]|$)|-embed/i

/** Announced as deprecated or already switched off, from the official pages on 2026-12-27. New ones are found by the rules below. */
const RETIRED: Partial<Record<ProviderType, RegExp>> = {
  openai: /^(gpt-3|gpt-4|chatgpt-|davinci|babbage|codex-mini|computer-use|o1|o3|o4|gpt-5(-(mini|nano|pro|codex|chat-latest))?(-\d{4}.*)?$|gpt-5\.1|gpt-5\.3-codex|gpt-5\.4-nano|gpt-5\.5-cyber)/i,
  anthropic: /^claude-(3|opus-4(-[015])?(-\d{8})?$|sonnet-4(-[05])?(-\d{8})?$|mythos-preview)/i,
  gemini: /^(gemini-(1|2|3)(\.0)?-|gemini-(1|2)\.|gemini-exp|gemini-4-argon|gemini-3\.[57]-flash$|gemini-3\.1-flash-lite|gemini-3-pro)/i
}

const DATE = /[-@](\d{8}|\d{4}-\d{2}-\d{2}|\d{4}|\d{2}-\d{4}|\d{2}-\d{2}|latest|\d{3})$/
const stem = (id: string) => id.replace(/:(free|batch|beta|extended|nitro|floor|thinking|exacto|online|tee)$/i, '').replace(DATE, '')

/** Splits "claude-opus-5-6" into the family "claude-opus-#" and 5.6. Sizes such as 35b or a3b are part of the family. */
export function family(id: string): { name: string; version: number } | null {
  const plain = stem(id).replace(/-(preview|exp|experimental)(-.*)?$/i, '')
  const m = /(^|[-/a-z])(\d{1,2})(?:[.-](\d{1,2}))?(?=[-/:]|$)/i.exec(plain)
  if (!m) return null
  return { name: `${plain.slice(0, m.index)}${m[1]}#${plain.slice(m.index + m[0].length)}`.toLowerCase(), version: Number(m[2]) * 100 + Number(m[3] ?? 0) }
}

export interface Listed { modelId: string; /** What the provider's own list says. */ hint: HiddenReason | null; manual: boolean }

/** Decides which models of one connection matter for a conversation. It works from names, so the user can always show or hide a model. */
export function hiddenReasons(type: ProviderType, models: Listed[]): Map<string, HiddenReason> {
  const out = new Map<string, HiddenReason>(), rest: Listed[] = []
  for (const m of models) {
    if (m.manual) continue
    if (m.hint) out.set(m.modelId, m.hint)
    else if ((type === 'custom' ? OTHER_USE_LOCAL : OTHER_USE).test(m.modelId)) out.set(m.modelId, 'other_use')
    // Google's moving names stand for models that are in the list anyway.
    else if (type === 'gemini' && /^gemini-(pro|flash|flash-lite)-latest$/i.test(m.modelId)) out.set(m.modelId, 'duplicate')
    else if (RETIRED[type]?.test(m.modelId)) out.set(m.modelId, 'old')
    else rest.push(m)
  }
  if (type === 'custom') return out // The user's own files are never called old.
  const ids = new Set(rest.map((m) => m.modelId)), byStem = new Map<string, string[]>()
  for (const { modelId } of rest) byStem.set(stem(modelId), [...(byStem.get(stem(modelId)) ?? []), modelId])
  for (const [name, list] of byStem) {
    if (list.length < 2) continue
    // Several entries for one model: the plain name first, then "latest", then the newest date.
    const best = ids.has(name) ? name : list.find((x) => x.endsWith('-latest')) ?? [...list].sort().at(-1)!
    for (const id of list) if (id !== best) out.set(id, 'duplicate')
  }
  const newest = new Map<string, number>()
  // A retired model still counts here, so an even older one does not come back in its place.
  for (const { modelId } of models.filter((m) => out.get(m.modelId) !== 'other_use')) { const f = family(modelId); if (f) newest.set(f.name, Math.max(newest.get(f.name) ?? 0, f.version)) }
  for (const { modelId } of rest) { const f = family(modelId); if (!out.has(modelId) && f && f.version < newest.get(f.name)!) out.set(modelId, 'old') }
  return out
}
