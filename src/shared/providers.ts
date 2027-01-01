import type { ProviderType } from './types'

export const PROVIDERS: Record<ProviderType, { label: string; baseUrl: string; note?: string }> = {
  custom: { label: 'Local or custom server', baseUrl: 'http://127.0.0.1:8080/v1', note: 'Any OpenAI-compatible server, such as llama.cpp, LM Studio or Ollama, on this device or your network.' },
  anthropic: { label: 'Anthropic', baseUrl: 'https://api.anthropic.com' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  gemini: { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', note: 'Google requires its paid service for apps offered to users in the EEA, Switzerland or the UK.' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com' },
  mistral: { label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1' },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' }
}
