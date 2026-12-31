import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Hardware } from '../src/main/strata/hardware'
import type { Release } from '../src/main/strata/release'
import type { ModelOffer } from '../src/main/strata/strata'

/** Stands for Strata's setup.py. Written for Node, which takes the place of Python in these tests. */
const SETUP = String.raw`const fs = require('fs'), path = require('path'), arg = (n) => process.argv[process.argv.indexOf(n) + 1]
const files = arg('--gguf-dir'), mode = JSON.parse(fs.readFileSync(path.join(KIT, 'mode.json'), 'utf8')), say = (e) => console.log(JSON.stringify(e))
console.log('Some text for people')
fs.writeFileSync(path.join(process.env.STRATA_INSTALL_DIR, 'env.json'), JSON.stringify(process.env))
if (mode.setup === 'fails') { say({ event: 'error', message: 'no space left' }); process.exit(1) }
if (mode.setup === 'hangs') setInterval(() => {}, 1000)
else {
  if (!fs.readdirSync(arg('--feed')).some((f) => f.includes('q4-lite'))) { say({ event: 'error', message: 'no engine package' }); process.exit(1) }
  const file = path.join(process.env.STRATA_INSTALL_DIR, 'strata-model.json')
  fs.writeFileSync(file, JSON.stringify({ args: ['--native', path.join(files, 'model.gguf'), '--vram-reserve-mib', '512', '--max-context', arg('--context')], files }))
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
  if (q.url === '/v1/models') return json({ data: [{ id: 'fake-qwen' }] })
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
    if (!p.vision && JSON.stringify(b.messages).includes('image_url')) { r.writeHead(400).end('{"error":{"message":"no vision encoder"}}'); return }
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
export const FAKE_MODEL = { name: 'Fake', by: 'nobody', licence: 'none', page: 'https://huggingface.co/x/y', from: '', family: 'fake', build: 'F', context: 131_072, files: [{ name: 'model.gguf', size: GGUF.length, sha256: sha(GGUF) }] }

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
    const control = readFileSync(zip), engine = Buffer.alloc(300_000, version), pack = (b: Buffer, url: string) => ({ platform: 'windows-x86_64', sha256: sha(b), size: b.length, installed_bytes: b.length, url })
    const list = Buffer.from(JSON.stringify({ control: { version, packages: [pack(control, 'control.zip')] }, shape_engines: { packages: [{ ...pack(engine, 'q4-lite-hip.tar.gz'), shape: 'q4_lite', backend: 'hip', variant: '', version }] } }))
    served.set(`/${version}/control.zip`, control); served.set(`/${version}/q4-lite-hip.tar.gz`, engine); served.set(`/${version}/strata-feed.json`, list)
    served.set(`/${version}/strata-feed.json.sig`, Buffer.from(JSON.stringify({ alg: 'ed25519', key_id: sha(raw).slice(0, 16), value: sign(null, list, privateKey).toString('base64') })))
    return { version, parts: version, files: '', feedHash: sha(list), key: raw.toString('base64'), sizes: { hip: control.length + engine.length } }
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
  const web = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model = { ...FAKE_MODEL, from: `${web}/model/` }
  /** The same with everything that can be chosen: drafting and pictures. */
  const rich: ModelOffer = { ...model, drafts: 3, perToken: { int8: 10_560, q4_0: 5760 }, pictures: { name: 'eyes.gguf', url: `${web}/model/eyes.gguf`, size: EYES.length, sha256: sha(EYES) } }
  for (const r of releases) r.files = `${web}/${r.version}/`
  const mode = (m: Record<string, unknown> = {}) => writeFileSync(path.join(files, 'mode.json'), JSON.stringify(m))
  mode()
  return {
    dir, files, rich, releases, served, asked, net, mode, root: path.join(dir, 's'),
    /** The user's own files. */
    mine: { folder: files, reuse: true }, /** Zorqel downloads them. */ get: { folder: path.join(dir, 'got'), reuse: false },
    options: { model, models: path.join(dir, 'got'), hardware: async () => CARD, python: () => process.execPath, pause: 10, startMs: 20_000 },
    starts: () => { try { return readFileSync(path.join(files, 'starts.txt'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { return [] } },
    last: () => JSON.parse(readFileSync(path.join(files, 'last.json'), 'utf8')),
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) })
  }
}
