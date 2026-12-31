import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MODELS } from '../src/main/strata/catalog'
import { connectStrata } from '../src/main/strata/connect'
import { judge, recommend } from '../src/main/strata/hardware'
import { less, levelsOf, profile, type Parts } from '../src/main/strata/load'
import { placeOf, RELEASES } from '../src/main/strata/release'
import { Strata, type StrataOptions } from '../src/main/strata/strata'
import { LOAD_FIELDS, RECOMMENDED, type LoadSettings } from '../src/shared/load'
import { BUILT_IN } from '../src/shared/types'
import { makeApp } from './setup'
import { CARD, strataKit } from './strata-kit'

// Several built-in models next to each other, with a fake engine.
const open: (() => Promise<void>)[] = []
afterEach(async () => { for (const c of open.splice(0).reverse()) await c() })
async function setUp(more: StrataOptions = {}) {
  const kit = await strataKit(['1.0.0']), app = makeApp(), all: Strata[] = []
  const make = (extra: StrataOptions = {}) => {
    const s = new Strata(kit.root, fetch, { ...kit.options, models: kit.several, releases: kit.releases, untested: true, ...more, ...extra })
    connectStrata(s, app.connections, app.gateway)
    all.push(s)
    return s
  }
  open.push(async () => { for (const s of all) await s.dispose(); await app.close(); await kit.close(); rmSync(kit.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })
  const rows = () => app.connections.models().filter((m) => m.connectionId === BUILT_IN)
  const ask = async (id = app.connections.builtInModel()!.id) => { let text = ''; for await (const e of app.gateway.stream({ modelRef: id, system: '', turns: [{ role: 'user', text: 'Hi', images: [] }], tools: [], thinkTokens: 0 }, AbortSignal.timeout(10_000))) if (e.type === 'text') text += e.text; return text }
  const get = (id: string) => ({ folder: path.join(kit.options.folder, id.split('/')[0]!), reuse: false, id })
  return { kit, app, make, rows, ask, get, started: () => kit.starts().at(-1).profile }
}

describe('several models', () => {
  it('installs a second version without getting shared files or the engine again, and changes between them', async () => {
    const { kit, make, rows, ask, get, started } = await setUp(), s = make(), got = (part: string) => kit.asked.filter((a) => a.url.includes(part)).length
    await s.install(get('fake/F'))
    await s.configure({ context: 32_768 })
    const first = rows()[0]!, before = kit.asked.length
    await s.install(get('fake/BIG'))
    expect(s.state()).toMatchObject({ phase: 'ready', chosen: 'fake/BIG', build: 'BIG', installed: ['fake/F', 'fake/BIG'], settings: RECOMMENDED })
    expect(kit.asked.slice(before).map((a) => a.url), 'its second file is the same as one that is there').toEqual(['/model/BIG.gguf'])
    expect(statSync(path.join(kit.get.folder, 'BIG-2.bin')).nlink, 'a second name and not a copy').toBe(2)
    // Both are in the list, but only the one in use is offered and answers.
    expect(rows().map((m) => [m.modelId, m.hidden])).toEqual(expect.arrayContaining([['fake-qwen', 'unused'], ['fake-BIG', null]]))
    expect(await ask()).toBe('Hello from 1.0.0')
    await expect(ask(first.id)).rejects.toThrow('not in use now')
    // Back: with its own settings, and the same entry as before.
    const starts = kit.starts().length
    await s.switchTo('fake/F')
    expect(s.state()).toMatchObject({ phase: 'ready', chosen: 'fake/F', settings: { context: 32_768 } })
    expect([kit.starts().length - starts, started().args.includes('32768')]).toEqual([1, true])
    expect(await ask(first.id)).toBe('Hello from 1.0.0')
    // It is the same after a restart.
    await s.dispose()
    const next = make()
    expect(next.state()).toMatchObject({ phase: 'asleep', chosen: 'fake/F', installed: ['fake/F', 'fake/BIG'] })
    expect(await ask(first.id)).toBe('Hello from 1.0.0')
    expect(got('q4-lite')).toBe(1)
  })

  it('deletes one model alone, keeps what another one uses, and the engine only goes with the last', async () => {
    const { kit, make, rows, ask, get } = await setUp(), s = make(), here = (f: string) => existsSync(path.join(kit.get.folder, f)), packs = (n: string) => existsSync(path.join(kit.root, '1.0.0/data/packs', n))
    await s.install(get('fake/F'))
    await s.install(get('fake/BIG'))
    await s.remove({ files: true, id: 'fake/F' })
    expect(s.state()).toMatchObject({ phase: 'ready', chosen: 'fake/BIG', installed: ['fake/BIG'] })
    expect([here('model.gguf'), here('BIG.gguf'), here('BIG-2.bin'), here('eyes.gguf'), packs('fake-F'), packs('fake-BIG')], 'the part for pictures belongs to both').toEqual([false, true, true, true, false, true])
    expect(rows().map((m) => m.modelId)).toEqual(['fake-BIG'])
    expect(await ask()).toBe('Hello from 1.0.0')
    // The one in use is deleted: the other takes its place, and is not loaded before it is needed.
    await s.install(get('fake/F'))
    await s.remove({ files: true })
    expect(s.state()).toMatchObject({ phase: 'asleep', chosen: 'fake/BIG' })
    expect(await ask()).toBe('Hello from 1.0.0')
    await s.remove({ files: true })
    expect([s.state().phase, rows().length, existsSync(path.join(kit.root, '1.0.0')), existsSync(kit.get.folder)]).toEqual(['none', 0, false, false])
  })

  it('keeps the first model when another one cannot be installed, or its installation is stopped', async () => {
    const { kit, make, ask, get, rows } = await setUp(), s = make()
    await s.install(get('fake/F'))
    const good = kit.served.get('/model/BIG.gguf')!
    kit.served.set('/model/BIG.gguf', Buffer.alloc(good.length, 'bad'))
    const { baseUrl } = s.address()!
    await expect(s.install(get('fake/BIG'))).rejects.toThrow('not the official file')
    expect(s.state()).toMatchObject({ phase: 'ready', chosen: 'fake/F', pending: 'fake/BIG', text: expect.stringContaining('Fake, BIG:') })
    expect(s.address()!.baseUrl, 'it was not even unloaded').toBe(baseUrl)
    // It fails later, when the first one was already unloaded.
    kit.served.set('/model/BIG.gguf', good)
    kit.mode({ noTools: true })
    await expect(s.install()).rejects.toThrow('tool call did not work')
    expect(s.state()).toMatchObject({ phase: 'ready', chosen: 'fake/F', installed: ['fake/F'] })
    expect(await ask()).toBe('Hello from 1.0.0')
    kit.mode()
    await s.install()
    expect(s.state()).toMatchObject({ phase: 'ready', chosen: 'fake/BIG', pending: null })
    expect(rows().filter((m) => !m.hidden)).toHaveLength(1)
  })

  it('gets the other engines, and gives each its settings', async () => {
    const { kit, make, ask, get, started, rows } = await setUp(), s = make()
    await s.install(get('fake/F'))
    const before = kit.asked.length
    await s.install(get('qwen36/Q4'))
    expect(kit.asked.slice(before).map((a) => a.url)).toEqual(['/1.0.0/strata-feed.json', '/1.0.0/strata-feed.json.sig', '/1.0.0/strata-engine-hip.tar.gz', '/model/Q4.gguf'])
    expect(started()).toMatchObject({ vision: { gpu: true, exe: 'component:x/strata-vision-hip' }, conversation_spill_persist: false })
    expect(started().args.join(' ')).toMatch(/--kv fp16 --mtp 2 --vision/)
    expect(kit.setups().at(-1)).not.toContain('--context')
    expect(await ask()).toBe('Hello from 1.0.0')
    await s.install(get('inkling/SQ'))
    const helper = path.join(kit.options.folder, 'inkling', 'helper.bin')
    expect(started()).toMatchObject({ drafting: 'auto', env: { STRATA_INK_DFLASH2: helper }, conversation_cache_gb: 0 })
    expect([existsSync(helper), rows().length]).toEqual([true, 3])
    expect(() => s.configure({ contextOnCard: 8192 })).toThrow('is not a setting of Third')
    await s.configure({ drafting: 0, pictures: 'off' })
    expect(started().args.slice(-2)).toEqual(['--draft', 'off'])
    expect([started().args.includes('--vision'), started().drafting]).toEqual([false, 'off'])
    // Three engines are there now, so nothing of them is downloaded again.
    const later = kit.asked.length
    await s.install(get('fake/BIG'))
    expect(kit.asked.slice(later).map((a) => a.url)).toEqual(['/model/BIG.gguf'])
  }, 40_000)

  it('takes over an installation from before there were several models', async () => {
    const { kit, make, ask, app } = await setUp({ models: undefined as never }), first = kit.several[0]!, id = MODELS[0]!.id, known = [{ ...first, id }], old = make({ models: known })
    await old.install({ ...kit.mine, id })
    await old.configure({ context: 65_536 })
    await old.dispose()
    // As 0.2.0-beta left it at first.
    const file = path.join(kit.root, 'state.json'), now = JSON.parse(readFileSync(file, 'utf8')), one = now.models[id]
    writeFileSync(file, JSON.stringify({ current: '1.0.0', previous: null, levels: {}, model: one.place, pending: false, on: true, idleMinutes: 30, checked: now.checked, settings: one.settings, worked: one.worked, speeds: [] }))
    renameSync(path.join(kit.root, '1.0.0/ready', `${id.replace('/', '_')}.json`), path.join(kit.root, '1.0.0/ready.json'))
    rmSync(path.join(kit.root, '1.0.0/engines.json'))
    const setups = kit.setups().length, asked = kit.asked.length, s = make({ models: known })
    expect(s.state()).toMatchObject({ phase: 'asleep', chosen: id, installed: [id], version: '1.0.0', idleMinutes: 30, settings: { context: 65_536 }, folder: kit.files, own: false })
    expect(await ask()).toBe('Hello from 1.0.0')
    expect([kit.setups().length, kit.asked.length], 'nothing is prepared or downloaded again').toEqual([setups, asked])
    expect(app.connections.models().filter((m) => m.connectionId === BUILT_IN)).toHaveLength(1)
  })

  it('offers only what ran on a real card, unless it is asked for the others', async () => {
    const { kit, make } = await setUp(), ids = async (s: Strata) => (await s.choices()).map((c) => c.id)
    expect(await ids(make({ untested: false }))).toEqual(['fake/F'])
    expect(await ids(make())).toEqual(kit.several.map((m) => m.id))
    expect((await make().choices()).map((c) => [c.id, c.tested, c.recommended])).toEqual([['fake/F', true, true], ['fake/BIG', false, false], ['qwen36/Q4', false, true], ['inkling/SQ', false, true]])
    mkdirSync(path.join(kit.dir, 'none'))
    expect(() => make().choose(path.join(kit.dir, 'none'), true, 'fake/BIG')).toThrow('BIG.gguf and BIG-2.bin')
  })
})

describe('the real list', () => {
  const pc = (name: string, gb: number, memory: number) => ({ ...CARD, cards: [{ name, vendor: 'amd' as const, memory: gb * 1024 ** 3 - 16e6, driver: CARD.cards[0]!.driver }], memory: memory * 1024 ** 3 - 100_000_000 })
  const best = (h: typeof CARD) => Object.fromEntries([...new Set(MODELS.map((m) => m.family))].map((family) => [family, recommend(MODELS.filter((m) => m.family === family).map((m) => ({ build: m.build, bytes: m.files.reduce((n, f) => n + f.size, 0), ...judge(h, m) })))?.build ?? null]))
  const level = (h: typeof CARD, id: string) => judge(h, MODELS.find((m) => m.id === id)!).level

  it('has fixed revisions and checksums from Hugging Face, and a package of the engine for each', () => {
    expect(new Set(MODELS.map((m) => m.id)).size).toBe(MODELS.length)
    for (const m of MODELS) {
      for (const f of [...m.files, ...(m.pictures ? [m.pictures] : []), ...(m.drafter ? [m.drafter] : [])]) {
        expect(f.url, m.id).toMatch(/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w./-]+$/)
        expect([f.sha256.length, f.size > 1e7, /^[\w.-]+$/.test(f.name)], f.name).toEqual([64, true, true])
      }
      expect(RELEASES[0]!.sizes[m.engine], m.engine).toBeDefined()
      expect(m.fields.every((k) => LOAD_FIELDS.some((f) => f.key === k))).toBe(true)
    }
    // Two versions must not fight over one name with different contents.
    const names = new Map<string, string>()
    for (const m of MODELS) for (const f of [...m.files, ...(m.pictures ? [m.pictures] : [])]) { const key = `${m.family}/${f.name}`; expect(names.get(key) ?? f.sha256, key).toBe(f.sha256); names.set(key, f.sha256) }
  })

  it('recommends a version for the PC, and says honestly what is too big', () => {
    expect(best(CARD)).toEqual({ 'qwen4-35b-a3b': 'UD-IQ4_XS', qwen36: 'UD-Q4_K_XL', ornith: 'Q4_K_M', 'inkling-2-mini': 'SQ-20', glimmer: 'GSQ-RCO-IQ3_XXS' })
    expect([level(CARD, 'qwen36/Q8_0'), level(CARD, 'ornith/Q5_K_M'), level(CARD, 'glimmer/GSQ-RCO-IQ3_S')]).toEqual(['too_big', 'slow', 'slow'])
    // More of everything: the larger versions. Less: the smallest, and it says that it will be slow, or nothing.
    expect(best(pc('AMD Radeon RX 7900 XTX', 24, 64))).toMatchObject({ qwen36: 'Q8_0', ornith: 'Q8_0', 'inkling-2-mini': 'SQ-20', glimmer: 'GSQ-RCO-IQ3_S' })
    expect([best(pc('AMD Radeon RX 6600', 8, 16)), level(pc('AMD Radeon RX 6600', 8, 32), 'inkling-2-mini/SQ-10')]).toEqual([{ 'qwen4-35b-a3b': null, qwen36: null, ornith: null, 'inkling-2-mini': 'SQ-10', glimmer: 'GSQ-RCO-IQ2_XS' }, 'slow'])
    expect(judge(CARD, MODELS.find((m) => m.family === 'inkling-2-mini')!).use).toEqual({ backend: 'hip', variant: 'rdna3' })
  })

  it('takes packages only from the project', () => {
    const at = (url: string) => placeOf(RELEASES[0]!, { url } as never)
    expect(at('strata-x.tar.gz')).toEqual({ name: 'strata-x.tar.gz', url: `${RELEASES[0]!.files}strata-x.tar.gz` })
    expect(at('https://github.com/Niko1221/Strata/releases/download/v0.2.46/strata-engine.tar.gz')?.name).toBe('strata-engine.tar.gz')
    for (const bad of ['https://example.com/x.tar.gz', 'https://github.com/other/Strata/releases/download/v1/x.tar.gz', '../x.tar.gz', 'https://github.com/Niko1221/Strata/releases/download/v1/../../x.tar.gz', 'a/b.zip']) expect(at(bad), bad).toBeNull()
  })
})

it('gives every engine less in the same order when memory is short, and never a conversation on the disk', () => {
  const parts: Parts = { draft: null, drafter: 'D', pictures: { file: 'P' } }, set = (s: Partial<LoadSettings>): LoadSettings => ({ ...RECOMMENDED, ...s })
  for (const [engine, own] of [
    ['strata', { exe: 'component:strata-engine', backend: 'hip', args: ['--native', 'm.gguf', '--max-context', '131072', '--prefill', 'auto', '--mtp', '2'] }],
    ['inkling2', { exe: 'component:strata-inkling', backend: 'hip', drafting: 'auto', args: ['--native', 'm.strata', '--max-context', '131072'] }],
    ['glimmer', { exe: 'component:strata-glimmer', backend: 'hip', drafting: 'off', args: ['--model', 'm.gguf', '--ctx', '131072', '--parallel', '1', '--kv', 'auto'] }]
  ] as const) {
    const LEVELS = levelsOf(engine), at = (n: number, s = set({})) => profile({ api_key: 'secret', ...own, args: [...own.args] }, LEVELS[n]!.args, s, parts, LEVELS[n]!.plain, engine)
    expect(less(at(0), at(1)), engine).toEqual(['pictures read by the processor'])
    expect(less(at(0), at(LEVELS.length - 1)), engine).toEqual(['a context of 16,384 instead of 131,072 tokens', 'no drafting', 'pictures read by the processor'])
    // A smaller choice of the user is never raised.
    expect(less(at(0, set({ context: 8192 })), at(LEVELS.length - 1, set({ context: 8192 })))[0], engine).toBe('no drafting')
    const p = at(0, set({ answers: 2, temperature: 0.5, thinkingLimit: 900 }))
    expect(p, engine).toMatchObject({ sampling: { temperature: 0.5 }, reasoning_budget_tokens: 900, conversation_spill_persist: false, tool_call_recovery: false, tool_markup_retry: false, open_browser: false, host: '127.0.0.1' })
    expect(p).not.toHaveProperty('api_key')
    expect(p.args.includes('--parallel') || p.parallel === 2, engine).toBe(true)
    if (engine === 'inkling2') expect(p.conversation_cache_gb).toBe(0)
    if (engine === 'glimmer') expect(at(0).args.join(' ')).toContain('--mmproj P --vision-mode auto --draft D')
    const off = at(0, set({ drafting: 0, pictures: 'off' })), text = JSON.stringify(off)
    expect([less(at(0), off).includes('no drafting'), text.includes('"P"'), text.includes('"D"')], engine).toEqual([true, false, false])
  }
})
