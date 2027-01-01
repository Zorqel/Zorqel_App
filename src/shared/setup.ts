import { BUILT_IN, type ProviderType } from './types'

/** How one model is used. null means "use server value": Zorqel sends nothing. */
export interface ModelSetup {
  temperature: number | null; topP: number | null; topK: number | null; minP: number | null; presence: number | null
  /** off, on, or a level the model knows. */
  reasoning: string | null
  /** Whether the model sees its reasoning from earlier replies again. */
  preserve: boolean | null
  maxTokens: number | null
  /** The most Brain may fill. Zorqel uses it itself and never sends it. */
  contextLimit: number | null
  prompt: { text: string; on: boolean; chat: boolean; brain: boolean }
}
export const NO_SETUP: ModelSetup = { temperature: null, topP: null, topK: null, minP: null, presence: null, reasoning: null, preserve: null, maxTokens: null, contextLimit: null, prompt: { text: '', on: true, chat: true, brain: true } }

export type SetupField = Exclude<keyof ModelSetup, 'prompt'>
const SAMPLING: SetupField[] = ['temperature', 'topP', 'topK', 'minP', 'presence'], ALWAYS: SetupField[] = ['maxTokens', 'contextLimit']

/** What a provider documents as changeable for each request (read on 2026-12-28). Everything else is hidden. */
export function fieldsFor(type: ProviderType, reasons: boolean): SetupField[] {
  switch (type) {
    case 'custom': return [...SAMPLING, 'reasoning', 'preserve', ...ALWAYS]
    case 'openrouter': return [...SAMPLING, 'reasoning', ...ALWAYS]
    case 'deepseek': case 'mistral': return ['temperature', 'topP', 'reasoning', ...ALWAYS]
    case 'openai': case 'gemini': return ['reasoning', ...ALWAYS]
    // Current Claude models reject sampling values.
    case 'anthropic': return [...(reasons ? ['reasoning' as const] : []), ...ALWAYS]
  }
}

const isQwen4 = (id: string) => /qwen[-_ ]?4(?!\d)/i.test(id), isGemma4 = (id: string) => /gemma[-_ ]?4(?!\d)/i.test(id)
export function reasoningLevels(type: ProviderType, modelId: string): string[] {
  if (type === 'custom') return isQwen4(modelId) ? ['off', 'low', 'high', 'xhigh'] : isGemma4(modelId) ? ['off', 'on'] : ['off', 'on', 'low', 'medium', 'high']
  if (type === 'deepseek') return ['off', 'low', 'high', 'max']
  return type === 'openrouter' || type === 'mistral' ? ['off', 'low', 'medium', 'high'] : ['low', 'medium', 'high']
}

export interface SetupPreset { id: string; name: string; fits: (modelId: string) => boolean; values: Partial<Omit<ModelSetup, 'prompt'>>; source: string }
const qwen = (id: string) => isQwen4(id) && /35b/i.test(id), gemma = (id: string) => isGemma4(id) && /26b/i.test(id)
const QWEN = 'https://huggingface.co/Qwen/Qwen4-35B-A3B', GEMMA = 'https://ai.google.dev/gemma/docs/core/model_card_4'
/** Values from the makers' own model cards, read on 2026-12-28. */
export const SETUP_PRESETS: SetupPreset[] = [
  { id: 'qwen4-thinking', name: 'Qwen4 35B A3B, thinking', fits: qwen, source: QWEN, values: { temperature: 1, topP: 0.95, topK: 20, minP: 0, presence: 0, reasoning: 'high', preserve: true } },
  { id: 'qwen4-direct', name: 'Qwen4 35B A3B, without thinking', fits: qwen, source: QWEN, values: { temperature: 0.7, topP: 0.8, topK: 20, minP: 0, presence: 1.5, reasoning: 'off', preserve: null } },
  { id: 'gemma4-thinking', name: 'Gemma 4 26B A4B, thinking', fits: gemma, source: GEMMA, values: { temperature: 1, topP: 0.95, topK: 64, minP: null, presence: null, reasoning: 'on', preserve: false } },
  { id: 'gemma4-direct', name: 'Gemma 4 26B A4B, without thinking', fits: gemma, source: GEMMA, values: { temperature: 1, topP: 0.95, topK: 64, minP: null, presence: null, reasoning: 'off', preserve: null } }
]

/** The context Brain works with: the user's limit, but never more than the server gives. */
export const agentContext = (m: { contextSize: number | null; setup: ModelSetup }): number | null =>
  m.setup.contextLimit === null ? m.contextSize : m.contextSize === null ? m.setup.contextLimit : Math.min(m.contextSize, m.setup.contextLimit)
/** Set when the user's limit is higher than what the running server gives. */
export const limitWarning = (m: { name: string; connectionId?: string; contextSize: number | null; contextLive: boolean; setup: ModelSetup }): string | null =>
  m.contextLive && m.contextSize !== null && m.setup.contextLimit !== null && m.setup.contextLimit > m.contextSize
    ? `The context limit for ${m.name} is ${m.setup.contextLimit.toLocaleString('en-US')} tokens in Zorqel, but the server gives only ${m.contextSize.toLocaleString('en-US')}. Zorqel uses the server's value. ${m.connectionId === BUILT_IN ? 'You can change the context in Settings, under Models.' : 'Context size, GPU and memory options can only be changed on the device that runs the server.'}` : null

/** A rough count, for when the server cannot count. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4)

export interface ServerInfo {
  /** Values from the server. null: it does not say. */
  model: string | null; context: number | null; build: string | null; sleeping: boolean | null
  slots: { total: number | null; busy: number | null }
  levels: string[]
  /** start: how the server was started. last: what the last request really used. */
  settings: { name: string; start: string | null; last: string | null }[]
  /** What could not be read, and why. */
  problems: string[]
}
