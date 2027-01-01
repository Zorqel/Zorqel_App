// Turns speech into text in a process of its own, so a crash or a full memory never touches Zorqel. It has no network code and writes nothing to the disk.
import { createRequire } from 'node:module'

const { OfflineRecognizer } = createRequire(import.meta.url)('sherpa-onnx-node')
const port = process.parentPort
const post = (m) => { if (port) port.postMessage(m); else if (process.connected) process.send(m) }
let recognizer = null

function hear({ samples, model, threads }) {
  recognizer ??= new OfflineRecognizer({ modelConfig: { whisper: { encoder: model.encoder, decoder: model.decoder, language: '', task: 'transcribe', tailPaddings: -1 }, tokens: model.tokens, numThreads: threads, provider: 'cpu' } })
  const stream = recognizer.createStream(), sound = new Int16Array(samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength))
  stream.acceptWaveform({ sampleRate: 16000, samples: Float32Array.from(sound, (x) => x / 32768) })
  recognizer.decode(stream)
  return recognizer.getResult(stream).text
}
const listen = (m) => { try { post({ type: 'text', id: m.id, text: hear(m) }) } catch (e) { post({ type: 'failed', id: m.id, message: String(e?.message ?? e) }) } }
if (port) port.on('message', (e) => listen(e.data)); else { process.on('message', listen); process.on('disconnect', () => process.exit()) }
post({ type: 'ready' })
