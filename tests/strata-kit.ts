import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Hardware } from '../src/main/strata/hardware'
import { FIRST } from '../src/main/strata/catalog'
import type { Release } from '../src/main/strata/release'
import type { ModelOffer } from '../src/main/strata/catalog'

/** Stands for Strata's setup.py. Written for Node, which takes the place of Python in these tests. */
const SETUP = String.raw`const fs = require('fs'), path = require('path'), arg = (n) => process.argv[process.argv.indexOf(n) + 1]
const given = arg('--gguf-dir'), one = fs.statSync(given).isFile(), files = one ? path.dirname(given) : given, mode = JSON.parse(fs.readFileSync(path.join(KIT, 'mode.json'), 'utf8')), say = (e) => console.log(JSON.stringify(e))
console.log('Some text for people')
fs.writeFileSync(path.join(process.env.STRATA_INSTALL_DIR, 'env.json'), JSON.stringify(process.env))
if (mode.setup === 'fails') { say({ event: 'error', message: 'no space left' }); process.exit(1) }
if (mode.setup === 'hangs') setInterval(() => {}, 1000)
else {
  const shapes = path.join(process.env.STRATA_COMPONENTS_DIR, 'have.json'), have = fs.existsSync(shapes) ? JSON.parse(fs.readFileSync(shapes, 'utf8')) : [], needs = { inkling: 'inkling', qwen36: 'strata-engine' }[arg('--family')] || 'q4-lite'
  if (!have.includes(needs) && !(needs !== 'strata-engine' && fs.readdirSync(arg('--feed')).some((f) => f.includes(needs)))) { say({ event: 'error', message: 'no engine package' }); process.exit(1) }
  fs.mkdirSync(path.dirname(shapes), { recursive: true })
  fs.writeFileSync(shapes, JSON.stringify([...new Set([...have, needs])]))
  if (one && !process.argv.includes('--custom-label')) { say({ event: 'error', message: 'not a folder' }); process.exit(1) }
  const tag = arg('--family') + '-' + (one ? 'custom-' + arg('--custom-label').toLowerCase() : arg('--model')), tokenizer = path.join(arg('--data-dir'), 'packs', tag, 'tokenizer')
  fs.mkdirSync(tokenizer, { recursive: true })
  fs.appendFileSync(path.join(KIT, 'setups.txt'), JSON.stringify(process.argv.slice(2)) + '\n')
  const file = path.join(process.env.STRATA_INSTALL_DIR, 'strata-' + tag + '.json'), first = one ? path.basename(given) : fs.readdirSync(files).find((f) => f.endsWith('.gguf') && f.includes(arg('--model') === 'F' ? 'model' : arg('--model')))
  fs.writeFileSync(file, JSON.stringify({ exe: 'component:x', backend: 'hip', model_name: tag, tokenizer, args: ['--native', path.join(files, first), '--vram-reserve-mib', '512', '--max-context', process.argv.includes('--context') ? arg('--context') : '131072'], files }))
  say({ event: 'done', exit_code: 0, run_config: file })
}`
/** Stands for Strata's tool that takes the draft layer out of the model file. */
const DRAFT = String.raw`const fs = require('fs'), path = require('path'), arg = (n) => process.argv[process.argv.indexOf(n) + 1]
if (JSON.parse(fs.readFileSync(path.join(KIT, 'mode.json'), 'utf8')).draftFails) process.exit(1)
if (!fs.existsSync(arg('--gguf'))) process.exit(2)
fs.mkdirSync(arg('--out'), { recursive: true })
for (const f of ['dense.bin', 'experts.bin']) fs.writeFileSync(path.join(arg('--out'), f), 'x')
fs.appendFileSync(path.join(KIT, 'drafts.txt'), 'made\n')`
/** Stands for "strata serve". */
const SERVE = String.raw`const fs = require('fs'), path = require('path'), http = require('http'), arg = (n) => process.argv[process.argv.indexOf(n) + 1]
// "components install-file": the general engine, which the set-up does not install itself.
if (process.argv[2] === 'components') {
  const have = path.join(process.env.STRATA_COMPONENTS_DIR, 'have.json')
  fs.mkdirSync(path.dirname(have), { recursive: true })
  fs.writeFileSync(have, JSON.stringify([...(fs.existsSync(have) ? JSON.parse(fs.readFileSync(have, 'utf8')) : []), path.basename(process.argv[4]).includes('strata-engine') ? 'strata-engine' : 'wrong']))
  process.exit(0)
}
// "scan": knows files by their size, not by their name. A model of 190,000 bytes counts as the known F.
if (process.argv[2] === 'scan') {
  const at = process.argv[3], dir = fs.statSync(at).isDirectory() ? at : path.dirname(at), all = fs.readdirSync(dir, { withFileTypes: true }), ggufs = all.filter((f) => f.isFile() && f.name.endsWith('.gguf')).map((f) => path.join(dir, f.name))
  const main = ggufs.find((f) => fs.statSync(f).size === 190000), rest = ggufs.find((f) => fs.statSync(f).size === 90000), inside = all.filter((f) => f.isDirectory()).map((f) => path.join(dir, f.name))
  console.log(JSON.stringify({ schema_version: 1, ok: ggufs.length > 0 || inside.length > 0, choices: ggufs.length ? [] : inside, use: main ? { family: 'fake', model: 'F', gguf_dir: dir, files: { ...(rest ? { shard2: rest } : {}), shard1: main } } : null }))
  process.exit(0)
}
// "models import": what Strata says about a file of the user. The name of the file decides here.
if (process.argv[2] === 'models') {
  const at = process.argv[4], name = path.basename(at), dir = path.dirname(at), parts = fs.readdirSync(dir).filter((f) => f.endsWith('.gguf') && f.split('-0000')[0] === name.split('-0000')[0]).sort()
  const bad = name.includes('gemma'), plan = { model_dir: dir, files: parts.map((n) => ({ name: n, path: path.join(dir, n), bytes: fs.statSync(path.join(dir, n)).size })), plain_issues: bad ? ['this model type is not supported by the Strata engine'] : [], candidate_selection: bad ? null : name === 'model.gguf' ? { family: 'fake', model: 'F', custom: false } : { family: 'fake', model: 'F-other', custom: true } }
  console.log(JSON.stringify({ schema_version: 1, ok: !bad, plan }))
  process.exit(bad ? 5 : 0)
}
const p = JSON.parse(fs.readFileSync(arg('--profile'), 'utf8')), mode = JSON.parse(fs.readFileSync(path.join(KIT, 'mode.json'), 'utf8')), key = process.env.STRATA_API_KEY
const reserve = Number(p.args[p.args.indexOf('--vram-reserve-mib') + 1]), context = Number(p.args[p.args.indexOf('--max-context') + 1]), VERSION = fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8')
fs.appendFileSync(path.join(KIT, 'starts.txt'), JSON.stringify({ version: VERSION, args: process.argv.slice(2), profile: p }) + '\n')
console.log('using the key ' + key)
if (mode.broken === VERSION) { console.log('error: cannot load'); process.exit(3) }
if (mode.needsReserve > reserve || mode.maxContext < context) { console.log('hipErrorOutOfMemory: the card is full'); process.exit(3) }
let working = 0, finished = 0, asked = 0
const server = http.createServer((q, r) => {
  if (!mode.open && q.headers.authorization !== 'Bearer ' + key) { r.writeHead(401).end('{}'); return }
  const json = (v) => r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v))
  if (q.url === '/v1/models') return json({ data: [{ id: p.model_name === 'fake-F' ? 'fake-qwen' : p.model_name }] })
  if (q.url.startsWith('/props')) return json({ build_info: 'Strata ' + VERSION, default_generation_settings: { n_ctx: context } })
  if (q.url === '/crash') process.exit(5)
  if (q.url === '/v1/telemetry' && mode.silent) return r.writeHead(404).end('{}')
  if (q.url === '/v1/telemetry') {
    asked++
    const [mem_used, mem_total] = mode.graphics || [15371075584, 17163091968]
    return json({
      schema_version: 1, instance: { state: 'ready' }, model: { id: 'fake-qwen', loaded: true, context }, asked,
      work: { active: working, queued: 0, requests: working ? [{ id: 'a', state: 'admitted', prompt_tokens: 83369, generated: null }] : [] },
      rates: { answer_tok_s: working ? 86.1 : null, prefill_tok_s: working ? 2596 : null },
      devices: mode.noCard ? [] : [{ index: 0, name: 'AMD Radeon RX 7800 XT', mem_used, mem_total, util: working ? 96 : 1, temp: 50, power: 232 }], ram: { used: 21303869440, total: 34282012672 },
      recent: finished ? [{ id: 'b' + finished, prompt_tokens: 1000, reused: 200, output_tokens: 600, prompt_ms: 400, decode_ms: 6000 }] : []
    })
  }
  let body = ''
  q.on('data', (d) => { body += d }).on('end', () => {
    if (q.url !== '/v1/chat/completions') { r.writeHead(404).end('{}'); return }
    const b = JSON.parse(body), send = (delta, finish_reason = null) => r.write('data: ' + JSON.stringify({ id: 'x', choices: [{ delta, finish_reason }] }) + '\n\n')
    fs.writeFileSync(path.join(KIT, 'last.json'), body)
    if (!p.vision && !p.args.includes('--vision') && JSON.stringify(b.messages).includes('image_url')) { r.writeHead(400).end('{"error":{"message":"no vision encoder"}}'); return }
    working++
    r.on('close', () => { working--; finished++ })
    r.writeHead(200, { 'content-type': 'text/event-stream' })
    if (b.tools && !mode.noTools) send({ tool_calls: [{ index: 0, id: 'c1', function: { name: b.tools[0].function.name, arguments: '{"city":"Oslo"}' } }] }, 'tool_calls')
    else send({ content: 'Hello from ' + VERSION }, 'stop')
    setTimeout(() => r.end('data: [DONE]\n\n'), mode.slow || 0)
  })
})
setTimeout(() => server.listen(Number(arg('--port')), arg('--host'), () => console.log('ready: http://127.0.0.1:' + arg('--port') + '/v1')), mode.loads || 0)`

export const CARD: Hardware = { cards: [{ name: 'AMD Radeon RX 7800 XT', vendor: 'amd', memory: 0x3ff000000, driver: '32.0.32031.5009' }], processor: { name: 'AMD Ryzen 7 5700X', avx2: true }, memory: 32 * 1024 ** 3 - 100_000_000, free: 100 * 1024 ** 3 }
const GGUF = Buffer.alloc(200_000, 'GGUF'), EYES = Buffer.alloc(50_000, 'EYES')
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const FAKE: ModelOffer = { id: 'fake/F', group: 'fake', model: 'Fake', label: 'F', memory: 5e9, name: 'Fake', by: 'nobody', licence: 'none', page: 'https://huggingface.co/x/y', family: 'fake', build: 'F', about: 'the only one', engine: 'q4_lite', ran: ['RX 7800 XT'], context: 131_072, files: [], fields: FIRST.fields }

/** A web server with signed packages of invented versions, and a folder with a "model" whose mode.json says how the engine behaves. */
export async function strataKit(versions: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zs-')), files = path.join(dir, 'model'), { publicKey, privateKey } = generateKeyPairSync('ed25519')
  mkdirSync(files)
  writeFileSync(path.join(files, 'model.gguf'), GGUF)
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32), served = new Map<string, Buffer>([['/model/model.gguf', GGUF], ['/model/eyes.gguf', EYES]])
  const asked: { url: string; range: string | undefined }[] = [], net: { cutAfter: number | null; off: boolean; /** Everything, or only addresses with this in them. */ slow: boolean | string } = { cutAfter: null, off: false, slow: false }
  const releases: Release[] = versions.map((version) => {
    const at = path.join(dir, `src-${version}`), zip = path.join(dir, `${version}.zip`)
    for (const d of ['', 'tools', 'data']) mkdirSync(path.join(at, d))
    writeFileSync(path.join(at, 'tools', 'qwen4_mtp_rt.py'), `const KIT = ${JSON.stringify(files)}\n${DRAFT}`)
    writeFileSync(path.join(at, 'data', 'draft_vocab.bin'), 'words')
    writeFileSync(path.join(at, 'data', 'draft_vocab_en.bin'), 'english')
    for (const [name, text] of [['setup.py', SETUP], ['strata.py', SERVE], ['VERSION', version]] as const) writeFileSync(path.join(at, name), name === 'VERSION' ? text : `const KIT = ${JSON.stringify(files)}\n${text}`)
    execFileSync(path.join(process.env.SystemRoot!, 'System32', 'tar.exe'), ['-a', '-cf', zip, '-C', at, '.'])
    const control = readFileSync(zip), engine = Buffer.alloc(300_000, version), small = Buffer.alloc(50_000, `i${version}`), general = Buffer.alloc(60_000, `g${version}`), pack = (b: Buffer, url: string) => ({ platform: 'windows-x86_64', sha256: sha(b), size: b.length, installed_bytes: b.length, url })
    const list = Buffer.from(JSON.stringify({ control: { version, packages: [pack(control, 'control.zip')] }, shape_engines: { packages: [{ ...pack(engine, 'q4-lite-hip.tar.gz'), shape: 'q4_lite', backend: 'hip', variant: '', version }, { ...pack(small, 'inkling-hip-rdna3.tar.gz'), shape: 'inkling2', backend: 'hip', variant: 'rdna3', version }] }, engine: { packages: [{ ...pack(general, 'strata-engine-hip.tar.gz'), backend: 'hip', variant: '', version: '0.9.0' }] } }))
    served.set(`/${version}/control.zip`, control); served.set(`/${version}/q4-lite-hip.tar.gz`, engine); served.set(`/${version}/inkling-hip-rdna3.tar.gz`, small); served.set(`/${version}/strata-engine-hip.tar.gz`, general); served.set(`/${version}/strata-feed.json`, list)
    served.set(`/${version}/strata-feed.json.sig`, Buffer.from(JSON.stringify({ alg: 'ed25519', key_id: sha(raw).slice(0, 16), value: sign(null, list, privateKey).toString('base64') })))
    return { version, parts: version, general: { hip: '0.9.0' }, files: '', feedHash: sha(list), key: raw.toString('base64'), control: control.length, sizes: { q4_lite: { hip: [engine.length, engine.length] as [number, number] }, inkling2: { rdna3: [small.length, small.length] as [number, number] }, strata: { hip: [general.length, general.length] as [number, number] } } }
  })
  const server = createServer((q, r) => {
    const body = served.get(q.url!), range = q.headers.range, from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0)
    asked.push({ url: q.url!, range })
    if (net.off || !body) { r.writeHead(404).end(); return }
    const part = body.subarray(from)
    r.writeHead(range ? 206 : 200, { 'content-length': part.length })
    if (net.cutAfter !== null && part.length > net.cutAfter) { r.write(part.subarray(0, net.cutAfter), () => setTimeout(() => r.destroy(), 30)); return }
    if (typeof net.slow === 'string' ? !q.url!.includes(net.slow) : !net.slow) { r.end(part); return }
    let sent = 0
    const timer = setInterval(() => { r.write(part.subarray(sent, sent += 5000)); if (sent >= part.length) r.end() ; if (sent >= part.length || r.destroyed) clearInterval(timer) }, 200)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const web = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: ModelOffer = { ...FAKE, files: [{ name: 'model.gguf', url: `${web}/model/model.gguf`, size: GGUF.length, sha256: sha(GGUF) }] }
  /** The same with everything that can be chosen: drafting and pictures. */
  const rich: ModelOffer = { ...model, drafts: 3, perToken: { int8: 10_560, q4_0: 5760 }, pictures: { name: 'eyes.gguf', url: `${web}/model/eyes.gguf`, size: EYES.length, sha256: sha(EYES) } }
  /** Other models, for tests with several. The second file of "big" is the same as the first model's. */
  const other = (name: string) => { const b = Buffer.alloc(100_000, name); served.set(`/model/${name}.gguf`, b); return { name: `${name}.gguf`, url: `${web}/model/${name}.gguf`, size: b.length, sha256: sha(b) } }
  const HELP = Buffer.alloc(30_000, 'HELP')
  served.set('/model/helper.bin', HELP)
  const several: ModelOffer[] = [rich,
    { ...rich, id: 'fake/HUGE', build: 'HUGE', label: 'HUGE', about: 'for a very large device', ran: [], memory: 90e9, files: [{ ...rich.files[0]!, name: 'HUGE.gguf' }] },
    { ...rich, id: 'fake/BIG', build: 'BIG', label: 'BIG', about: 'a larger one', ran: [], memory: 25e9, files: [other('BIG'), { ...model.files[0]!, name: 'BIG-2.bin' }] },
    { ...rich, id: 'qwen36/Q4', group: 'second', model: 'Second', name: 'Second', family: 'qwen36', build: 'Q4', label: 'Q4', ran: [], about: 'with the general engine', engine: 'strata', drafts: 2, files: [other('Q4')], fields: ['context', 'drafting', 'pictures', 'temperature'] },
    { ...rich, id: 'inkling/SQ', group: 'third', model: 'Third', name: 'Third', family: 'inkling', build: 'SQ', label: 'SQ', ran: [], about: 'with a helper', engine: 'inkling2', drafts: 1, files: [other('SQ')], drafter: { name: 'helper.bin', url: `${web}/model/helper.bin`, size: HELP.length, sha256: sha(HELP) }, fields: ['context', 'drafting', 'pictures'] }]
  for (const r of releases) r.files = `${web}/${r.version}/`
  const mode = (m: Record<string, unknown> = {}) => writeFileSync(path.join(files, 'mode.json'), JSON.stringify(m))
  mode()
  return {
    dir, files, rich, several, releases, served, asked, net, mode, root: path.join(dir, 's'),
    /** The user's own files. */
    mine: { folder: files, reuse: true }, /** Zorqel downloads them. */ get: { folder: path.join(dir, 'got', 'fake'), reuse: false },
    setups: () => { try { return readFileSync(path.join(files, 'setups.txt'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]) } catch { return [] } },
    options: { models: [model], folder: path.join(dir, 'got'), hardware: async () => CARD, python: () => process.execPath, pause: 10, startMs: 20_000 },
    starts: () => { try { return readFileSync(path.join(files, 'starts.txt'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { return [] } },
    last: () => JSON.parse(readFileSync(path.join(files, 'last.json'), 'utf8')),
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) })
  }
}
