import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectStrata } from '../src/main/strata/connect'
import { less, LEVELS, profile, type Parts } from '../src/main/strata/load'
import { speedSteps } from '../src/main/strata/speed'
import { MODELS } from '../src/main/strata/catalog'
import { Strata, type StrataOptions } from '../src/main/strata/strata'
import { checkLoad, chosenLoad, LOAD_FIELDS, RECOMMENDED, sameLoad, type LoadSettings } from '../src/shared/load'
import { BUILT_IN, type StrataState } from '../src/shared/types'
import { makeApp, type TestApp } from './setup'
import { strataKit } from './strata-kit'

// How the built-in model is loaded, with a fake engine in place of the real one.
const open: (() => Promise<void>)[] = []
afterEach(async () => { for (const c of open.splice(0).reverse()) await c() })

const set = (s: Partial<LoadSettings>): LoadSettings => ({ ...RECOMMENDED, ...s })
const PNG = { mime: 'image/png', base64: 'iVBORw0KGgo=' }
async function setUp(more: StrataOptions = {}, install = true) {
  const kit = await strataKit(['1.0.0']), app: TestApp = makeApp(), seen: StrataState[] = [], all: Strata[] = []
  const make = () => {
    const s = new Strata(kit.root, fetch, { ...kit.options, models: [kit.rich], releases: kit.releases, ...more })
    connectStrata(s, app.connections, app.gateway)
    s.onChange = (x) => seen.push(x)
    all.push(s)
    return s
  }
  open.push(async () => { for (const s of all) await s.dispose(); await app.close(); await kit.close(); rmSync(kit.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })
  const s = make(), model = () => app.connections.models().find((m) => m.connectionId === BUILT_IN)!
  const ask = async (images: typeof PNG[] = []) => { let text = ''; for await (const e of app.gateway.stream({ modelRef: model().id, system: '', turns: [{ role: 'user', text: 'Hi', images }], tools: [], thinkTokens: 500 }, AbortSignal.timeout(10_000))) if (e.type === 'text') text += e.text; return text }
  if (install) await s.install(kit.mine)
  const answers = (url: string) => fetch(url).then(() => true, () => false)
  return { kit, app, s, make, seen, model, ask, answers, started: () => kit.starts().at(-1).profile }
}
const argOf = (p: { args: string[] }, name: string) => { const i = p.args.indexOf(name); return i < 0 ? null : p.args[i + 1] }

describe('the list of settings', () => {
  it('takes only known settings with values that make sense', () => {
    expect(checkLoad({})).toEqual(RECOMMENDED)
    expect(checkLoad({ context: 65_536, drafting: 0, pictures: 'card', fitOutput: false, topK: 20 })).toEqual(set({ context: 65_536, drafting: 0, pictures: 'card', fitOutput: false, topK: 20 }))
    // A number of the user between the offered ones.
    expect(checkLoad({ context: 100_000 }).context).toBe(100_000)
    for (const bad of [null, [], 'x', { context: 100 }, { context: 5000.5 }, { context: '65536' }, { context: 1e9 }, { drafting: 9 }, { pictures: true }, { topK: 65 }, { temperature: NaN }, { memory: 'fp8' }, { answers: 5 }]) expect(() => checkLoad(bad), JSON.stringify(bad)).toThrow()
    expect(() => checkLoad({ topK: 65 })).toThrow('Top K: use a whole number from 1 to 64')
  })
  it('refuses everything that belongs to Zorqel or opens the engine', () => {
    for (const key of ['host', 'port', 'api_key', 'args', 'user_args', 'api_monitor', 'open_browser', 'cors_origins', 'mcp', 'conversation_spill_persist', 'exe', '__proto__x']) expect(() => checkLoad({ [key]: 'x' }), key).toThrow('is not a setting')
  })
  it('has one field for each setting, and shows only what differs', () => {
    expect(LOAD_FIELDS.map((f) => f.key).sort()).toEqual(Object.keys(RECOMMENDED).sort())
    expect(chosenLoad(set({ drafting: 0 }))).toEqual({ drafting: 0 })
    expect([sameLoad(set({ context: 8192 }), set({ context: 8192 })), sameLoad(set({ context: 8192 }), RECOMMENDED)]).toEqual([true, false])
  })
})

describe('what the engine gets', () => {
  const own = { api_key: 'secret', exe: 'component:strata-q4-lite', backend: 'hip', drafting: 'off', mtp: false, effort: 'high', args: ['--native', 'm.gguf', '--kv', 'int8', '--spec', '2', '--max-context', '131072', '--kv-resident', '32768', '--vram-reserve-mib', '512'] }
  const parts: Parts = { draft: { folder: 'D', ahead: 3 }, pictures: { file: 'P' } }
  it('stays as Strata chose it, with drafting as recommended', () => {
    expect(profile(own, {})).toMatchObject({ args: own.args, drafting: 'off', mtp: false, effort: 'high', host: '127.0.0.1' })
    const p = profile(own, {}, RECOMMENDED, parts)
    expect(p).toMatchObject({ args: [...own.args, '--vision'], drafting: 'mtp', mtp: true, qwen4_mtp: 'D', qwen4_mtp_mode: 'on', qwen4_mtp_spec: 3 })
    expect(p.vision, 'the graphics card reads pictures').toMatchObject({ gpu: true, mmproj: 'P' })
    expect(profile(own, {}, RECOMMENDED, { ...parts, pictures: null })).not.toHaveProperty('vision')
    expect(profile(own, {}, set({ pictures: 'off' }), parts)).not.toHaveProperty('vision')
    expect(p).not.toHaveProperty('api_key')
    expect(profile(own, {}, set({ drafting: 0 }), parts)).toMatchObject({ drafting: 'off', mtp: false })
  })
  it('gets each setting under the engine\'s name for it', () => {
    const p = profile(own, {}, set({ context: 65_536, contextOnCard: 16_384, memory: 'q4_0', reserve: 2048, drafting: 4, draftSure: 0.3, pictures: 'card', pictureTokens: 500, answers: 2, effort: 'off', effortPosition: 'end', thinkingLimit: 900, fitOutput: false, silence: 60, temperature: 0, topP: 0.9, topK: 20, minP: 0.1 }), parts)
    expect(['--max-context', '--kv-resident', '--kv', '--vram-reserve-mib'].map((n) => argOf(p, n))).toEqual(['65536', '16384', 'q4_0', '2048'])
    expect(p).toMatchObject({
      user_args: ['--vram-reserve-mib', '2048'], qwen4_mtp_spec: 4, qwen4_mtp_min_p: 0.3, parallel: 2, effort: 'off', thinking: 'off', ui_thinking_written: 'off', effort_position: 'end', reasoning_budget_tokens: 900, fit_max_tokens: false, engine_silence_s: 60,
      sampling: { temperature: 0, top_p: 0.9, top_k: 20, min_p: 0.1 }, vision: { exe: 'component:strata-q4-lite/strata-vision-hip', cpu_exe: 'component:strata-q4-lite/strata-vision', mmproj: 'P', model: 'm.gguf', gpu: true, max_tokens: 500 }
    })
    expect(p.args.at(-1)).toBe('--vision')
    expect(profile(own, {}, set({ pictures: 'processor' }), parts).vision).toMatchObject({ gpu: false, exe: 'component:strata-q4-lite/strata-vision' })
    // A small context is not split between the card and the normal memory.
    expect(profile(own, {}, set({ context: 32_768 })).args).not.toContain('--kv-resident')
  })
  it('never raises a value of the user when memory is short, and names what is less', () => {
    const wish = set({ context: 16_384, reserve: 4096, pictures: 'card', answers: 2 }), at = (n: number) => profile(own, LEVELS[n]!.args, wish, parts, LEVELS[n]!.plain)
    const low = at(LEVELS.length - 1)
    expect(['--max-context', '--vram-reserve-mib'].map((n) => argOf(low, n))).toEqual(['16384', '4096'])
    expect(low.user_args).toEqual(['--vram-reserve-mib', '4096'])
    expect(less(at(0), at(0))).toEqual([])
    expect(less(at(0), low)).toEqual(expect.arrayContaining(['no drafting', 'one answer at a time', 'pictures read by the processor']))
    // Pictures go to the processor before drafting is given up.
    const some = LEVELS.findIndex((l) => l.plain === 'pictures')
    expect(less(at(some - 1), at(some))).toEqual(['pictures read by the processor'])
    expect(some).toBeLessThan(LEVELS.findIndex((l) => l.plain === true))
    expect(less(profile(own, {}), profile(own, LEVELS.find((l) => l.args['--max-context'] === 65_536)!.args))[0]).toBe('a context of 65,536 instead of 131,072 tokens')
  })
})

describe('changing them', () => {
  it('prepares drafting once, without a download, and turns it off again', async () => {
    const { kit, s, started } = await setUp(), folder = path.join(kit.root, '1.0.0', 'data', 'draft')
    expect(started()).toMatchObject({ qwen4_mtp: folder, qwen4_mtp_spec: 3 })
    expect(readFileSync(path.join(folder, 'draft_vocab.bin'), 'utf8')).toBe('words')
    expect(s.state()).toMatchObject({ can: { drafting: 3 }, less: [] })
    await s.configure({ draftWords: 'en' })
    expect(readFileSync(path.join(folder, 'draft_vocab.bin'), 'utf8')).toBe('english')
    expect(readFileSync(path.join(kit.files, 'drafts.txt'), 'utf8')).toBe('made\n')
    await s.configure({ drafting: 0 })
    expect(started()).not.toHaveProperty('qwen4_mtp')
    expect(kit.asked.some((a) => a.url === '/model/model.gguf')).toBe(false)
  })
  it('runs without drafting when its part cannot be made, and says so', async () => {
    const { kit, s } = await setUp({}, false)
    kit.mode({ draftFails: true })
    await s.install(kit.mine)
    expect(s.state()).toMatchObject({ phase: 'ready', less: ['no drafting, because its part could not be made'] })
  })
  it('sees pictures from the start, and downloads the part for them once', async () => {
    const { kit, s, model, ask, started, make, app } = await setUp({}, false)
    expect((await s.offer(kit.files, true)).parts, 'the size is shown before').toMatchObject([{ size: kit.rich.pictures!.size }])
    await s.install(kit.mine)
    expect(s.state()).toMatchObject({ settings: RECOMMENDED, less: [] })
    expect(started().vision).toMatchObject({ gpu: true })
    expect(model().images).toBe('yes')
    expect(await ask([PNG])).toBe('Hello from 1.0.0')
    // Not into the user's own folder.
    const file = path.join(kit.root, 'pictures', 'eyes.gguf')
    expect([started().vision.mmproj, existsSync(file), existsSync(path.join(kit.files, 'eyes.gguf'))]).toEqual([file, true, false])
    expect(s.state().can.pictures).toEqual({ size: 0 })
    // Also after Zorqel was closed.
    await s.dispose()
    const next = make()
    expect(next.state().settings).toEqual(RECOMMENDED)
    expect(await ask([PNG])).toBe('Hello from 1.0.0')
    await next.configure({ pictures: 'off' })
    expect(model().images).toBe('no')
    await expect(ask([PNG])).rejects.toThrow('cannot read images')
    expect(kit.asked.filter((a) => a.url === '/model/eyes.gguf')).toHaveLength(1)
    await next.remove({ files: true })
    expect([existsSync(file), next.state().settings, app.connections.models().length]).toEqual([false, RECOMMENDED, 0])
  })
  it('uses a picture part that lies next to the model or above it, and never a wrong one', async () => {
    const { kit, s, started } = await setUp({}, false), beside = path.join(kit.files, 'eyes.gguf'), above = path.join(kit.dir, 'eyes.gguf')
    writeFileSync(above, kit.served.get('/model/eyes.gguf')!)
    await s.install(kit.mine)
    expect(started().vision).toMatchObject({ gpu: true, mmproj: above })
    await s.configure({ pictures: 'processor' })
    expect(started().vision.mmproj).toBe(above)
    writeFileSync(beside, Buffer.alloc(kit.rich.pictures!.size, 'x'))
    await expect(s.configure({ pictures: 'card' })).rejects.toThrow('is not the file that was tested')
    expect(s.state()).toMatchObject({ phase: 'ready', settings: set({ pictures: 'processor' }) })
    // The default does not use it either, and says why there are none.
    await s.configure({})
    expect(started()).not.toHaveProperty('vision')
    expect(s.state()).toMatchObject({ phase: 'ready', less: [expect.stringContaining('no pictures')] })
    expect(existsSync(beside)).toBe(true)
    expect(kit.asked.some((a) => a.url === '/model/eyes.gguf')).toBe(false)
  })
  it('keeps the settings and the running model when the download fails or the disk is full', async () => {
    const free = { now: 1e12 }, { kit, s, ask, model } = await setUp({ free: async () => free.now }, false)
    // Only the part for pictures is missing on the server. The model is installed without it.
    kit.served.delete('/model/eyes.gguf')
    await s.install(kit.mine)
    expect([s.state().phase, model().images, s.state().less]).toEqual(['ready', 'no', [expect.stringContaining('no pictures')]])
    kit.net.off = true
    await expect(s.configure({ pictures: 'card' })).rejects.toThrow()
    expect(s.state()).toMatchObject({ phase: 'ready', settings: RECOMMENDED })
    expect(s.state().text).toContain('The settings did not change.')
    free.now = 10
    await expect(s.configure({ pictures: 'card' })).rejects.toThrow('not enough space')
    expect(await ask()).toBe('Hello from 1.0.0')
    expect(kit.starts()).toHaveLength(1)
  })
  it('does not change chosen settings by itself when they do not fit, and goes back to the last that worked', async () => {
    const { kit, s, model } = await setUp()
    kit.mode({ maxContext: 131_072 })
    await s.configure({ context: 65_536 })
    expect(model().contextSize).toBe(65_536)
    const before = kit.starts().length
    await expect(s.configure({ context: 262_144 })).rejects.toThrow('These settings need more memory')
    expect(kit.starts()).toHaveLength(before + 1)
    expect(s.state()).toMatchObject({ phase: 'failed', settings: { context: 262_144 }, worked: { context: 65_536 } })
    await s.configure(s.state().worked)
    expect(s.state()).toMatchObject({ phase: 'ready', settings: { context: 65_536 }, less: [] })
  })
  it('lowers them on a later start when memory became short, says what, and tries the full ones after a save', async () => {
    const { kit, s, model } = await setUp()
    await s.configure({ answers: 2 })
    kit.mode({ maxContext: 65_536 })
    await s.restart()
    expect(s.state()).toMatchObject({ phase: 'ready', lowered: true })
    expect(s.state().less).toEqual(expect.arrayContaining(['a context of 65,536 instead of 131,072 tokens', 'no drafting', 'one answer at a time']))
    expect(model().contextSize).toBe(65_536)
    kit.mode()
    await s.configure({ answers: 2 })
    expect(s.state()).toMatchObject({ lowered: false, less: [] })
  })
  it('lets a message wait while it loads again, and keeps the model when only the download is stopped', async () => {
    const { kit, s, ask, answers } = await setUp({}, false), eyes = kit.served.get('/model/eyes.gguf')!
    // The part for pictures is not there yet, so it can be downloaded below.
    kit.served.delete('/model/eyes.gguf')
    await s.install(kit.mine)
    kit.mode({ loads: 1500 })
    const change = s.configure({ context: 32_768 })
    await expect.poll(() => s.state().phase).toBe('starting')
    expect(() => s.configure({})).toThrow('busy')
    expect(await ask()).toBe('Hello from 1.0.0')
    await change
    kit.served.set('/model/eyes.gguf', eyes)
    kit.net.slow = true
    const pictures = s.configure({ pictures: 'card' }).catch((e) => e.message), { baseUrl } = s.address()!
    await expect.poll(() => s.state().done).toBeGreaterThan(0)
    expect(s.state()).toMatchObject({ phase: 'installing', text: 'Downloading the part for pictures' })
    await s.stop()
    expect(await pictures).toBe('Stopped.')
    expect(s.state()).toMatchObject({ phase: 'ready', settings: { context: 32_768, pictures: null } })
    expect(await answers(`${baseUrl}/models`)).toBe(true)
    // Closing Zorqel ends the model too, not only the download.
    void s.configure({ pictures: 'card' }).catch(() => {})
    await s.dispose()
    expect(await answers(`${baseUrl}/models`)).toBe(false)
  })
  it('saves while it is stopped, does not start it, and refuses unknown settings', async () => {
    const { kit, s, started } = await setUp()
    await s.stop()
    await s.configure({ context: 32_768 })
    expect([s.state().phase, kit.starts().length]).toEqual(['stopped', 1])
    expect(() => s.configure({ host: '0.0.0.0' })).toThrow('is not a setting')
    await s.start()
    expect(argOf(started(), '--max-context')).toBe('32768')
  })
  it('starts with the recommended ones when the saved ones are damaged', async () => {
    const { kit, s, make } = await setUp(), file = path.join(kit.root, 'state.json')
    await s.dispose()
    const saved = JSON.parse(readFileSync(file, 'utf8')), [id] = Object.keys(saved.models)
    writeFileSync(file, JSON.stringify({ ...saved, models: { [id!]: { ...saved.models[id!], settings: { host: '0.0.0.0' }, worked: 5, speeds: [{ settings: { x: 1 } }] } } }))
    expect(make().state()).toMatchObject({ phase: 'asleep', settings: RECOMMENDED, worked: null, speeds: [] })
  })
})

describe('the speed test', () => {
  it('measures reading, code and text through the gateway, and keeps the results with their settings', async () => {
    const { kit, s, seen, make } = await setUp()
    await s.measure()
    expect(s.state().speeds).toMatchObject([{ settings: RECOMMENDED, lowered: false, reading: 2000, code: 100, text: 100 }])
    expect(kit.last()).toMatchObject({ max_tokens: 400 })
    expect(seen.some((x) => x.text === 'Testing the speed, step 2 of 5')).toBe(true)
    expect(s.state()).toMatchObject({ phase: 'ready', text: '' })
    await s.configure({ drafting: 0 })
    await s.measure()
    expect(s.state().speeds.map((x) => x.settings.drafting)).toEqual([0, null])
    await s.dispose()
    expect(make().state().speeds).toHaveLength(2)
  })
  it('invents nothing: it needs a loaded, free model that reports its speed', async () => {
    const { kit, s, app, model } = await setUp()
    const done = app.connections.use(model().id)
    await expect(s.measure()).rejects.toThrow('working now')
    done()
    kit.mode({ silent: true })
    await s.restart()
    await expect(s.measure()).rejects.toThrow()
    expect(s.state()).toMatchObject({ phase: 'ready', speeds: [] })
    expect(s.state().text).toContain('could not be measured')
    await s.stop()
    await expect(s.measure()).rejects.toThrow('Load the model first')
  })
  it('stops together with the model', async () => {
    const { kit, s, answers } = await setUp(), { baseUrl } = s.address()!
    kit.mode({ slow: 3000 })
    await s.restart()
    const at = s.address()!.baseUrl, test = s.measure().catch((e) => e.message)
    await expect.poll(() => s.state().text).toContain('Testing the speed')
    await s.stop()
    expect(await test).toBe('Stopped.')
    expect([s.state().phase, s.state().speeds, await answers(`${at}/models`), await answers(`${baseUrl}/models`)]).toEqual(['stopped', [], false, false])
  })
  it('asks something new each time, so nothing comes from before', () => {
    const [a, b] = [speedSteps(), speedSteps()]
    expect(a.map((x) => x.kind)).toEqual(['reading', 'code', 'text', 'code', 'text'])
    a.forEach((x, i) => expect(x.prompt.slice(0, 20)).not.toBe(b[i]!.prompt.slice(0, 20)))
  })
})

it('names the part for pictures of the real model with a fixed revision and a checksum', () => {
  expect(MODELS[0]!.pictures!.url).toMatch(/^https:\/\/huggingface\.co\/unsloth\/[^/]+\/resolve\/[0-9a-f]{40}\//)
  expect(MODELS[0]!.pictures!.sha256).toMatch(/^[0-9a-f]{64}$/)
})

it('does not say "ready" with new settings before the model is loaded with them', async () => {
  const { s, kit } = await setUp(), seen: string[] = []
  const timer = setInterval(() => { const { phase, settings } = s.state(); if (settings.context === 65_536) seen.push(phase) }, 1)
  const before = kit.starts().length
  await s.configure({ context: 65_536 })
  clearInterval(timer)
  expect(seen.slice(0, seen.lastIndexOf('starting') + 1).filter((p) => p !== 'starting'), 'the page must not offer Delete in between').toEqual([])
  expect([seen.includes('starting'), s.state().phase, kit.starts().length]).toEqual([true, 'ready', before + 1])
})
