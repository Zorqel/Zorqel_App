import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FIRST, MODELS } from '../src/main/strata/catalog'
import { connectStrata } from '../src/main/strata/connect'
import { judge, recommend, roomy } from '../src/main/strata/hardware'
import { less, levelsOf, profile, type Parts } from '../src/main/strata/load'
import { engineVersion, placeOf, RELEASES } from '../src/main/strata/release'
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
    const s = new Strata(kit.root, fetch, { ...kit.options, models: kit.several, releases: kit.releases, ...more, ...extra })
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
    const { kit, make, ask, app } = await setUp({ models: undefined as never }), first = kit.several[0]!, id = FIRST.id, known = [{ ...first, id }], old = make({ models: known })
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

  it('lists everything: first what fits on the card, then what shares, then what does not fit', async () => {
    const { kit, make } = await setUp(), s = make()
    expect((await s.choices()).map((c) => [c.id, c.level, c.recommended])).toEqual([['fake/F', 'well', true], ['fake/BIG', 'slow', false], ['fake/HUGE', 'too_big', false], ['qwen36/Q4', 'well', true], ['inkling/SQ', 'well', true]])
    await expect(s.install({ folder: kit.files, reuse: true, id: 'fake/HUGE' })).rejects.toThrow('does not fit')
    // The same list on another device.
    const small = make({ hardware: async () => ({ ...CARD, cards: [{ ...CARD.cards[0]!, memory: 6 * 1024 ** 3 }], memory: 8 * 1024 ** 3 }) })
    expect((await small.choices()).slice(0, 3).map((c) => [c.id, c.level])).toEqual([['fake/F', 'slow'], ['fake/HUGE', 'too_big'], ['fake/BIG', 'too_big']])
    mkdirSync(path.join(kit.dir, 'none'))
    expect(() => make().choose(path.join(kit.dir, 'none'), true, 'fake/BIG')).toThrow('BIG.gguf and BIG-2.bin')
  })

  it('puts a model together that is stored in pieces, also after an interruption, and checks the whole', async () => {
    const { kit, make, ask, get } = await setUp(), first = kit.several[0]!, [a, b] = [Buffer.alloc(70_000, 'one'), Buffer.alloc(40_000, 'two')], sha = (x: Buffer) => createHash('sha256').update(x).digest('hex'), web = first.files[0]!.url.replace(/model\.gguf$/, '')
    kit.served.set('/model/P.a', a); kit.served.set('/model/P.b', b)
    const pieces = [{ name: 'P.a', url: `${web}P.a`, size: a.length, sha256: sha(a) }, { name: 'P.b', url: `${web}P.b`, size: b.length, sha256: sha(b) }], whole = Buffer.concat([a, b])
    const s = make({ models: [{ ...first, id: 'fake/P', build: 'P', files: [{ name: 'P.gguf', url: '', size: whole.length, sha256: sha(whole), pieces }, { ...first.files[0]!, name: 'sub/more.bin' }] }] }), dir = kit.get.folder
    // As if the device was turned off while it was put together.
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'P.gguf.joining'), Buffer.concat([a, b.subarray(0, 9)]))
    await s.install(get('fake/P'))
    expect(kit.asked.filter((x) => x.url.startsWith('/model/P')).map((x) => x.url), 'the first piece was still there').toEqual(['/model/P.b'])
    expect(readFileSync(path.join(dir, 'P.gguf')).equals(whole)).toBe(true)
    expect(readdirSync(dir).sort()).toEqual(['P.gguf', 'eyes.gguf', 'sub'])
    expect(await ask()).toBe('Hello from 1.0.0')
    await s.remove({ files: true })
    expect(existsSync(dir)).toBe(false)
  })

  it('remembers where the files of each model are, and looks whether they are still there', async () => {
    const { kit, make, get } = await setUp(), places = path.join(kit.dir, 'settings', 'model-folders.json'), downloaded = async (s: ReturnType<typeof make>) => (await s.choices()).filter((c) => c.downloaded).map((c) => c.id)
    const s = make({ places })
    expect(await downloaded(s)).toEqual([])
    // Chosen once, without installing it.
    expect(s.choose(kit.files, true, 'fake/F')).toEqual({ folder: kit.files, reuse: true })
    expect(await downloaded(s)).toContain('fake/F')
    await s.dispose()
    // Another start, and nothing is left of the engine.
    rmSync(kit.root, { recursive: true, force: true })
    const later = make({ places })
    expect(await later.offer(null, false, 'fake/F')).toMatchObject({ folder: kit.files, own: false, downloaded: true, model: { size: 0 } })
    await later.install({ folder: kit.files, reuse: true, id: 'fake/F' })
    await later.remove({ files: true })
    expect(existsSync(path.join(kit.files, 'model.gguf')), 'the files of the user stay').toBe(true)
    expect(await downloaded(later)).toContain('fake/F')
    // Files that Zorqel downloaded stay its own, and can be deleted without the engine.
    await later.install(get('qwen36/Q4'))
    await later.remove({ files: false })
    const kept = await later.offer(null, false, 'qwen36/Q4')
    expect(kept).toMatchObject({ own: true, downloaded: true })
    await later.remove({ files: true, id: 'qwen36/Q4' })
    expect([existsSync(kept.folder), (await later.offer(null, false, 'qwen36/Q4')).downloaded]).toEqual([false, false])
    // The user moved the files away.
    rmSync(path.join(kit.files, 'model.gguf'))
    expect(await downloaded(later)).not.toContain('fake/F')
    expect(await later.offer(null, false, 'fake/F')).toMatchObject({ own: true, downloaded: false })
  })

  it('runs a model file of the user that is not in the menus, and only says what Strata says about it', async () => {
    const { kit, make, ask } = await setUp(), mine = path.join(kit.dir, 'mine'), s = make()
    mkdirSync(mine)
    writeFileSync(path.join(mine, 'Free-Q4-00001-of-00002.gguf'), Buffer.alloc(190_000, 'a'))
    writeFileSync(path.join(mine, 'Free-Q4-00002-of-00002.gguf'), Buffer.alloc(90_000, 'b'))
    writeFileSync(path.join(mine, 'gemma.gguf'), 'x')
    // Without an engine, only Strata's own program is fetched for the question.
    const id = await s.addOwn(path.join(mine, 'Free-Q4-00001-of-00002.gguf'))
    expect(kit.asked.map((x) => x.url)).toEqual(['/1.0.0/strata-feed.json', '/1.0.0/strata-feed.json.sig', '/1.0.0/control.zip'])
    await expect(s.addOwn(path.join(mine, 'gemma.gguf'))).rejects.toThrow('The engine cannot run this model. This model type is not supported by the Strata engine.')
    expect(s.state().phase).toBe('none')
    const mineOnly = async (x: typeof s) => (await x.choices()).filter((c) => c.own)
    expect(await mineOnly(s)).toMatchObject([{ id, label: 'Free-Q4', downloaded: true, installed: false, recommended: false, about: 'Runs like Fake, F' }])
    expect((await s.choices()).filter((c) => !c.own).length, 'the menus stay as they are').toBe(5)
    expect(await s.offer(null, false, id)).toMatchObject({ mine: true, own: false, downloaded: true, folder: mine, tested: false })
    await s.install({ folder: mine, reuse: true, id })
    const setup = kit.setups().at(-1)!
    expect(setup.slice(setup.indexOf('--family'), setup.indexOf('--data-dir'))).toEqual(['--family', 'fake', '--model', 'F', '--gguf-dir', path.join(mine, 'Free-Q4-00001-of-00002.gguf'), '--custom-label', 'Free-Q4', '--gguf-file', `shard1=${path.join(mine, 'Free-Q4-00001-of-00002.gguf')}`, '--gguf-file', `shard2=${path.join(mine, 'Free-Q4-00002-of-00002.gguf')}`])
    expect(await ask()).toBe('Hello from 1.0.0')
    expect(s.lines().join('\n'), 'names of files do not get into the log').not.toContain('gemma')
    // It is still there after a restart, and the files are never deleted.
    await s.dispose()
    const next = make()
    expect([next.state().chosen, next.state().build, (await mineOnly(next))[0]!.installed]).toEqual([id, 'Free-Q4', true])
    await next.remove({ files: true, id })
    expect([await mineOnly(next), readdirSync(mine).length]).toEqual([[], 3])
  })

  it('recognises a file that is in the menus, and says when a file of the user is gone', async () => {
    const { kit, make } = await setUp(), s = make()
    expect(await s.addOwn(path.join(kit.files, 'model.gguf'))).toBe('fake/F')
    expect((await s.choices()).filter((c) => c.own)).toEqual([])
    // A changed model with names of its own, as the owner had it: the folder is enough, and so is any of its files.
    const changed = path.join(kit.dir, 'changed'), parts = ['Z-main.gguf', 'A-tables.gguf'].map((n) => path.join(changed, n))
    mkdirSync(changed); writeFileSync(parts[0]!, Buffer.alloc(190_000, 'a')); writeFileSync(parts[1]!, Buffer.alloc(90_000, 'b'))
    const one = await s.addOwn(changed)
    expect([await s.addOwn(parts[0]!), await s.addOwn(parts[1]!)]).toEqual([one, one])
    expect((await s.choices()).filter((c) => c.own)).toMatchObject([{ label: 'Z-main', bytes: 190_000, about: 'Runs like Fake, F' }])
    await s.install({ folder: changed, reuse: true, id: one })
    expect(kit.setups().at(-1)!.filter((a) => a.startsWith('shard'))).toEqual([`shard1=${parts[0]}`, `shard2=${parts[1]}`])
    await expect(s.addOwn(kit.dir)).rejects.toThrow('There are several models here')
    await s.remove({ files: false, id: one })
    const mine = path.join(kit.dir, 'mine2'), file = path.join(mine, 'B.gguf')
    mkdirSync(mine); writeFileSync(file, Buffer.alloc(1000))
    const id = await s.addOwn(file)
    rmSync(file)
    expect(await s.offer(null, false, id)).toMatchObject({ mine: true, downloaded: false })
    await expect(s.install({ folder: mine, reuse: false, id })).rejects.toThrow('not where they were')
    await s.remove({ files: false, id })
    expect((await s.choices()).filter((c) => c.own)).toEqual([])
  })
})

describe('the real list', () => {
  const pc = (name: string, gb: number, memory: number) => ({ ...CARD, cards: [{ name, vendor: 'amd' as const, memory: gb * 1024 ** 3 - 16e6, driver: CARD.cards[0]!.driver }], memory: memory * 1024 ** 3 - 100_000_000 })
  const list = (h: typeof CARD, group: string) => MODELS.filter((m) => m.group === group).map((m) => ({ label: m.label, bytes: m.memory, roomy: roomy(h, m), ...judge(h, m) }))
  const best = (h: typeof CARD) => Object.fromEntries([...new Set(MODELS.map((m) => m.group))].map((group) => [group, recommend(list(h, group))?.label ?? null]))
  const level = (h: typeof CARD, id: string) => judge(h, MODELS.find((m) => m.id === id)!).level

  it('has fixed revisions and checksums from Hugging Face, and a package of the engine for each', () => {
    expect(new Set(MODELS.map((m) => m.id)).size).toBe(MODELS.length)
    for (const m of MODELS) {
      for (const f of [...m.files, ...(m.pictures ? [m.pictures] : []), ...(m.drafter ? [m.drafter] : [])]) {
        for (const x of f.pieces ?? [f]) expect(x.url, m.id).toMatch(/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w./-]+$/)
        if (f.pieces) expect(f.pieces.reduce((n, x) => n + x.size, 0)).toBe(f.size)
        expect([/^[0-9a-f]{64}$/.test(f.sha256), f.size > 0, /^(tokenizer\/)?[\w.-]+$/.test(f.name)], f.name).toEqual([true, true, true])
      }
      expect(RELEASES[0]!.sizes[m.engine], m.engine).toBeDefined()
      expect(m.fields.every((k) => LOAD_FIELDS.some((f) => f.key === k))).toBe(true)
    }
    // Two versions must not fight over one name with different contents.
    const names = new Map<string, string>()
    for (const m of MODELS) for (const f of [...m.files, ...(m.pictures ? [m.pictures] : [])]) { const key = `${m.family}/${f.name}`; expect(names.get(key) ?? f.sha256, key).toBe(f.sha256); names.set(key, f.sha256) }
  })

  it('has all the models of Strata, and works out for each device what fits', () => {
    expect([...new Set(MODELS.map((m) => m.model))]).toEqual(['Qwen3.8 Flash Next', 'Qwen3.6 35B A3B', 'Hy4 Flash', 'Inkling 2 Mini', 'Ling 3.2 Air', 'NemoChonk Nano 95B A7B', 'Qwen4 35B A3B', 'Muse Glimmer 1.5 30B', 'DeepSeek V4.1 Flash'])
    const count = (h: typeof CARD, group: string) => Object.fromEntries((['well', 'slow', 'too_big'] as const).map((l) => [l, list(h, group).filter((x) => x.level === l).length]))
    // 16 GB and 32 GB, as in step 1.
    expect(level(CARD, FIRST.id), 'measured: 14 GB on the card, and the rest beside it').toBe('slow')
    expect(best(CARD)).toMatchObject({ 'qwen4-35b-a3b': 'UD-IQ4_XS', 'qwen3.6-35b-a3b': 'UD-Q4_K_XL', 'inkling-2-mini': 'GSQ-RCO-IQ3_S', glimmer: 'GSQ-RCO-IQ3_XXS', 'hy4-flash': null, 'ling-3.2-air': null, 'deepseek-v4.1-flash': null })
    expect(count(CARD, 'glimmer').well).toBeGreaterThan(0)
    expect(level(CARD, 'coder/IQ1_M'), 'the only Flash Next that Strata names for such a device, besides Gyro').toBe('slow')
    expect(['qwen/IQ3_S', 'nemochonk/Ultra', 'qwen36/Q8_0', 'ling-3.2-air/SQ-96'].map((id) => level(CARD, id))).toEqual(['too_big', 'too_big', 'too_big', 'too_big'])
    // A small device, a large one, and one without a card that can do it.
    const small = pc('AMD Radeon RX 6600', 8, 16), large = pc('AMD Radeon RX 7900 XTX', 24, 128)
    expect([level(small, 'inkling-2-mini/SQ-10'), level(small, FIRST.id), best(small)['qwen3.6-35b-a3b']]).toEqual(['slow', 'too_big', null])
    expect([level(large, FIRST.id), level(large, 'qwen/IQ3_S'), level(large, 'ling-3.2-air/SQ-96'), level(large, 'deepseek41/GSQ-RCO-IQ1_S')]).toEqual(['well', 'slow', 'slow', 'slow'])
    expect(new Set(MODELS.map((m) => judge({ ...CARD, cards: [] }, m).level))).toEqual(new Set(['unsupported']))
    expect(judge(CARD, MODELS.find((m) => m.family === 'inkling-2-mini')!).use).toEqual({ backend: 'hip', variant: 'rdna3' })
  })

  it('names the engine by its own number, which differs for the general one', () => {
    const r = RELEASES[0]!
    expect([engineVersion(r, 'q4_lite', 'hip'), engineVersion(r, 'inkling2', 'cuda'), engineVersion(r, 'strata', 'hip'), engineVersion(r, 'strata', 'cuda')]).toEqual(['0.1.99', '0.1.99', '0.1.98', '0.1.97'])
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
