// Checks a shared model from another device: nothing answers without the key, and with it only the pages that are shared.
// Usage: node scripts/share-check.mjs <address>. It asks for the key, does not show it, and writes it nowhere.
// In PowerShell, with the key in the clipboard: Get-Clipboard | node scripts/share-check.mjs <address>
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'

const address = process.argv[2]
if (!/^https?:\/\//.test(address ?? '')) { console.log('Usage: node scripts/share-check.mjs https://your-address/v1'); process.exit(2) }
const root = address.replace(/\/+$/, '').replace(/\/v1$/, '')
const key = await new Promise((resolve) => {
  process.stdout.write(process.stdin.isTTY ? 'Paste the key and press Enter. Nothing appears while you do: ' : 'Reading the key.')
  const ask = createInterface({ input: process.stdin, output: new Writable({ write: (_c, _e, done) => done() }), terminal: !!process.stdin.isTTY })
  ask.question('', (line) => { ask.close(); process.stdout.write('\n'); resolve(line.trim()) })
})
if (!key) { console.log('No key was entered.'); process.exit(2) }

const SHARED = [['GET', '/v1/models'], ['GET', '/props'], ['GET', '/v1/monitor']]
const CLOSED = [['GET', '/'], ['GET', '/health'], ['GET', '/config'], ['POST', '/config'], ['GET', '/settings'], ['POST', '/settings'], ['GET', '/mcp'], ['POST', '/mcp'], ['GET', '/slots'], ['GET', '/metrics'], ['GET', '/status'], ['GET', '/v1/telemetry'], ['POST', '/v1/messages'], ['POST', '/v1/completions'], ['POST', '/v1/embeddings'], ['POST', '/v1/chat/completions/control'], ['POST', '/tokenize'], ['POST', '/load'], ['POST', '/unload'], ['POST', '/v1/models'], ['DELETE', '/v1/models'], ['GET', '/v1/chat/completions'], ['GET', '/share'], ['GET', '/keys.json']]
const hello = { stream: true, max_tokens: 2000, messages: [{ role: 'user', content: 'Answer with one word: hello' }] }
let wrong = 0
const say = (ok, text) => { if (!ok) wrong++; console.log(`${ok ? 'ok   ' : 'WRONG'} ${text}`) }
const call = async (method, page, k, body) => {
  try {
    const r = await fetch(root + page, { method, redirect: 'manual', signal: AbortSignal.timeout(300_000), headers: { 'content-type': 'application/json', ...(k ? { authorization: `Bearer ${k}` } : {}) }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) })
    return { status: r.status, text: await r.text() }
  } catch (e) { return { status: 0, text: e.cause?.code ?? e.message } }
}
/** Some at a time, because each wrong key makes the next answer slower. */
const all = async (list, run) => { for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map(run)) }

const first = await call('GET', '/v1/models', key)
if (first.status !== 200) { console.log(`The address does not accept this key: ${first.status || first.text}. Check the address, the key, and that sharing is on.`); process.exit(1) }

console.log('The key was accepted. This takes about a minute, because each wrong key makes the next answer slower.\n401 means refused, and 404 means not shared.')
console.log('\nWithout a key, nothing may answer')
await all([...SHARED, ...CLOSED, ['POST', '/v1/chat/completions']], async ([m, p]) => { const r = await call(m, p, null, hello); say(r.status === 401, `${m} ${p}: ${r.status || r.text}`) })
console.log('\nWith a wrong key, nothing may answer')
await all([['GET', '/v1/models'], ['GET', '/v1/monitor'], ['POST', '/v1/chat/completions']], async ([m, p]) => { const r = await call(m, p, `${key}x`, hello); say(r.status === 401, `${m} ${p}: ${r.status || r.text}`) })
console.log('\nWith the key, only the shared pages answer')
await all(SHARED, async ([m, p]) => { const r = await call(m, p, key); say(r.status === 200, `${m} ${p}: ${r.status || r.text}`) })
await all(CLOSED, async ([m, p]) => { const r = await call(m, p, key); say(r.status === 404, `${m} ${p}: ${r.status || r.text}`) })
console.log('\nThe model works')
const began = Date.now(), chat = await call('POST', '/v1/chat/completions', key, hello)
say(chat.status === 200 && chat.text.includes('[DONE]') && !chat.text.includes('"error"'), `A chat, in ${((Date.now() - began) / 1000).toFixed(1)} s: ${chat.status || chat.text}`)
const tool = await call('POST', '/v1/chat/completions', key, { ...hello, messages: [{ role: 'user', content: 'What is the weather in Oslo? Use the tool.' }], tools: [{ type: 'function', function: { name: 'weather', description: 'The weather in a city', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } } }] })
say(tool.status === 200 && tool.text.includes('"weather"'), `A tool call: ${tool.status || tool.text}`)
console.log(wrong ? `\n${wrong} checks were wrong.` : '\nAll checks are right.')
process.exit(wrong ? 1 : 0)
