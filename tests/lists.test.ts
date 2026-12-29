import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PRESETS } from '../src/main/presets'
import { family, hiddenReasons } from '../src/main/relevance'
import type { ProviderType } from '../src/shared/types'
import { KEY, startFake, type Fake } from './fake-server'
import { makeApp, type TestApp } from './setup'

const shown = (type: ProviderType, ids: string[]) => { const h = hiddenReasons(type, ids.map((modelId) => ({ modelId, hint: null, manual: false }))); return ids.filter((x) => !h.has(x)) }

describe('which models are shown', () => {
  it('keeps current conversation models of Google and leaves out the rest', () => {
    expect(shown('gemini', ['gemini-helium', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-3.8-flash-tts', 'gemini-live-1', 'gemini-4-live-translate', 'gemini-3.1-flash-image-preview', 'gemini-embedding-2', 'imagen-4', 'veo-4', 'gemini-omni-1.2-flash', 'gemini-robotics-er-2', 'lyria-3', 'nano-banana-pro']))
      .toEqual(['gemini-helium', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash'])
  })
  it('does the same for the other providers', () => {
    expect(shown('openai', ['gpt-6.3-astra', 'gpt-6.3-astra-2026-12-01', 'gpt-6.2-astra', 'gpt-6-luna', 'gpt-4o', 'gpt-3.5-turbo', 'o3', 'gpt-5', 'whisper-1', 'tts-1-hd', 'gpt-image-2.6-flare', 'gpt-realtime-2.1', 'text-embedding-3-large', 'omni-moderation-latest', 'sora-2'])).toEqual(['gpt-6.3-astra', 'gpt-6-luna'])
    expect(shown('anthropic', ['claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-4-1-20250805', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-3-haiku-20240307'])).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'])
    expect(shown('mistral', ['mistral-large-latest', 'mistral-large-2512', 'codestral-2508', 'codestral-2501', 'mistral-embed', 'mistral-ocr-latest', 'voxtral-mini-latest'])).toEqual(['mistral-large-latest', 'codestral-2508'])
    expect(shown('openrouter', ['z-ai/glm-5.4', 'z-ai/glm-5.3', 'z-ai/glm-5.4:batch', 'qwen/qwen4-35b-a3b', 'qwen/qwen4-max'])).toEqual(['z-ai/glm-5.4', 'qwen/qwen4-35b-a3b', 'qwen/qwen4-max'])
  })
  it('shows new models it has never heard of', () => {
    expect(shown('gemini', ['gemini-xenon', 'gemini-5-neon', 'gemini-4-neon'])).toEqual(['gemini-xenon', 'gemini-5-neon'])
  })
  it('never calls the user\'s own local models old', () => {
    const mine = ['Qwen4-35B-A3B-UD-Q4_K_XL.gguf', 'qwen3-8b.gguf', 'qwen2.5-7b', 'llama-3.2-vision', 'gpt-4o-clone']
    expect(shown('custom', [...mine, 'nomic-embed-text', 'whisper-large'])).toEqual(mine)
  })
  it('tells versions from sizes', () => {
    expect(family('claude-opus-5-6')).toEqual({ name: 'claude-opus-#', version: 506 })
    expect(family('gemini-3.8-flash')).toEqual({ name: 'gemini-#-flash', version: 308 })
    expect(family('gpt-oss-120b')).toBeNull()
  })
})

describe('in the app', () => {
  let app: TestApp, fake: Fake
  beforeEach(async () => { app = makeApp(); fake = await startFake() })
  afterEach(async () => { await app.close(); await fake.close() })

  it('keeps hidden models usable, follows the user\'s choice, and never hides one the user typed', async () => {
    const c = await app.connections.save({ name: 'x', type: 'custom', baseUrl: `${fake.url}/v1`, apiKey: KEY })
    await app.connections.refreshModels(c.id)
    app.db.run("UPDATE models SET hint = 'old' WHERE model_id = 'text-only'")
    app.connections.addModel({ connectionId: c.id, modelId: 'my-whisper' })
    const get = (id: string) => app.connections.models().find((m) => m.modelId === id)!
    expect([get('text-only').hidden, get('my-whisper').hidden, get('small-model.gguf').hidden]).toEqual(['old', null, null])
    app.connections.show({ id: get('text-only').id, show: true }); app.connections.show({ id: get('small-model.gguf').id, show: false })
    await app.connections.refreshModels(c.id)
    expect([get('text-only').hidden, get('small-model.gguf').hidden]).toEqual([null, 'user'])
    expect(app.connections.model(get('small-model.gguf').id).modelId).toBe('small-model.gguf')
  })

  it('shows the user\'s own name everywhere, and sends the real one', async () => {
    const ref = await app.connect(`${fake.url}/v1`, 'small-model.gguf'), chat = app.chats.create({ projectId: null, modelRef: ref })
    await app.say(chat.id, ref, 'Hello')
    app.connections.rename({ id: ref, alias: 'Gemma4' })
    await app.connections.refreshModels(app.connections.list()[0]!.id)
    expect(app.connections.models().find((m) => m.id === ref)).toMatchObject({ name: 'Gemma4', alias: 'Gemma4', modelId: 'small-model.gguf' })
    expect(app.chats.messages(chat.id).at(-1)!.modelLabel, 'earlier replies too').toBe('Gemma4')
    expect((await app.say(chat.id, ref, 'Again')).modelLabel).toBe('Gemma4')
    expect(fake.seen.findLast((s) => s.body?.messages)!.body.model).toBe('small-model.gguf')
    app.connections.rename({ id: ref, alias: null })
    expect(app.connections.model(ref).name).toBe('small-model')
  })

  it('fixes the version of every ready-made server and keeps usage reports off', () => {
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length)
    for (const p of PRESETS) {
      const l = p.launch('C:/x', 'C:/data', 'C:/tools')
      if ('url' in l) { expect(l.url, p.id).toMatch(/^https:\/\//); continue }
      expect(['npx', 'uvx', 'uv']).toContain(l.command)
      expect(l.args.some((a) => (l.command === 'npx' ? /@\d+\.\d+\.\d+$/ : /==[\d.]+(a\d+)?$/).test(a)), p.id).toBe(true)
      expect(l.args.join(' '), p.id).not.toMatch(/latest/)
    }
    expect(PRESETS.find((p) => p.id === 'blender')!.launch('', '', '')).toMatchObject({ env: { DISABLE_TELEMETRY: 'true' } })
    expect(JSON.stringify(PRESETS.find((p) => p.id === 'devtools')!.launch('', '', ''))).toContain('--no-usage-statistics')
  })

  it('checks what a ready-made server needs, and keeps its token out of the database', async () => {
    await expect(app.mcp.usePreset({ presetId: 'nothing', enabled: true })).rejects.toThrow('not in the list')
    await expect(app.mcp.usePreset({ presetId: 'files', enabled: true })).rejects.toThrow('choose a folder')
    await expect(app.mcp.usePreset({ presetId: 'files', enabled: true, option: 'C:/no/such/folder' })).rejects.toThrow('choose a folder')
    await expect(app.mcp.usePreset({ presetId: 'github', enabled: true })).rejects.toThrow('enter the GitHub access token')
    await app.mcp.usePreset({ presetId: 'github', enabled: false, option: 'ghp_secretsecretsecret' })
    expect(JSON.stringify(await app.mcp.list())).not.toContain('ghp_')
    expect(JSON.stringify(app.db.all('SELECT * FROM mcp_servers'))).not.toContain('ghp_')
    expect((await app.mcp.list())[0]).toMatchObject({ name: 'GitHub', preset: 'github', enabled: false, secretNames: ['Authorization'] })
  })
})
