// Puts the speech engine in place: sherpa-onnx, unmodified, only the parts for 64-bit Windows. Usage: npm run voice
import { createHash } from 'node:crypto'
import { cpSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

const from = path.resolve('node_modules'), to = path.resolve('vendor/voice'), VERSION = '2.0.4'
const HASHES = {
  'sherpa-onnx-win-x64/sherpa-onnx.node': '8501a425761496a0938d9cb53ee4f012dc69b1dfc4ea26c8fabac1dbf5d785fd',
  'sherpa-onnx-win-x64/sherpa-onnx-c-api.dll': 'a04ecaa783110bb823e712e0b15f9c38382d793e40410ba9350929b6716c07ec',
  'sherpa-onnx-win-x64/onnxruntime.dll': '7f66f939a881baf4f46a2216496798edf4a1429878b646d12674aa62f27d8a25'
}
rmSync(to, { recursive: true, force: true })
for (const name of ['sherpa-onnx-node', 'sherpa-onnx-win-x64']) {
  const { version } = JSON.parse(readFileSync(path.join(from, name, 'package.json'), 'utf8'))
  if (version !== VERSION) throw new Error(`${name} is ${version}, but ${VERSION} was tested.`)
  cpSync(path.join(from, name), path.join(to, 'node_modules', name), { recursive: true, filter: (f) => !f.endsWith('onnxruntime_providers_shared.dll') })
}
for (const [file, hash] of Object.entries(HASHES)) if (createHash('sha256').update(readFileSync(path.join(to, 'node_modules', file))).digest('hex') !== hash) throw new Error(`${file} is not the expected file.`)
cpSync('voice/helper.mjs', path.join(to, 'helper.mjs'))
console.log('The speech engine is in place.')
