// Copies the character maps pdf.js needs to read some Asian-language PDFs, and collects licence notices.
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

cpSync('node_modules/pdfjs-dist/cmaps', 'src/renderer/public/cmaps', { recursive: true })

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages
const roots = ['react', 'react-dom', 'zod', '@modelcontextprotocol/sdk', '@anthropic-ai/sdk', 'pdfjs-dist', 'marked', 'dompurify', 'highlight.js', 'diff', '@opencode/client', 'koffi', '@koromix/koffi-win32-x64', 'semver']
const find = (name, from) => { for (let at = from; ; at = at.includes('/node_modules/') ? at.slice(0, at.lastIndexOf('/node_modules/')) : '') { const key = `${at ? `${at}/` : ''}node_modules/${name}`; if (lock[key]) return key; if (!at) return null } }
const seen = new Set()
const queue = roots.map((n) => find(n, ''))
while (queue.length) {
  const key = queue.pop()
  if (!key || seen.has(key)) continue
  seen.add(key)
  for (const n of Object.keys(lock[key].dependencies ?? {})) queue.push(find(n, key))
}
const parts = ['# Third-party notices', '', 'Zorqel includes the packages below. Electron and Chromium notices are installed next to the app as LICENSE.electron.txt and LICENSES.chromium.html.', '']
for (const key of [...seen].sort()) {
  const pkg = JSON.parse(readFileSync(path.join(key, 'package.json'), 'utf8'))
  const files = existsSync(key) ? readdirSync(key).filter((f) => /^(licen[cs]e|notice|copying)/i.test(f)) : []
  parts.push(`## ${pkg.name} ${pkg.version}`, '', `Licence: ${typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license ?? pkg.licenses)}`, '')
  for (const f of files) parts.push('```text', readFileSync(path.join(key, f), 'utf8').trim(), '```', '')
}
parts.push('## @microsoft/mxc-sdk 1.3.0 (sandbox)', '', 'Only the parts for the process sandbox on 64-bit Windows are included, unmodified. Zorqel is not made or endorsed by Microsoft.', '', '```text', readFileSync('node_modules/@microsoft/mxc-sdk/LICENSE.md', 'utf8').trim(), '```', '')
parts.push('## Not included: the built-in model and its engine', '', 'They are only downloaded when a user installs the built-in model, and they come with their own licence texts.', '', '- Strata 0.2.47, by the Strata project: MIT. Its package for AMD cards contains parts of AMD ROCm under MIT and similar licences, the one for NVIDIA cards contains parts under licences of NVIDIA. Source: https://github.com/Niko1221/Strata. Zorqel is not made or endorsed by the Strata project.', '- The models have the licences of their makers. Zorqel shows the maker, the licence and the page of each one before it is installed. Some have rules for use: Hy4 Flash, NemoChonk, Muse Glimmer, Swift 1.5, and Flash Next in the versions of Unsloth and agentionai.', '')
const text = (file) => readFileSync(`licenses/${file}`, 'utf8').trim()
parts.push('## OpenCode 2.6.7 (engine/opencode.exe)', '', 'Included unmodified, as a program of its own. Source: https://github.com/anomalyco/opencode. Zorqel is not made or endorsed by the OpenCode project.', '', '```text', text('opencode.txt'), '```', '',
  'OpenCode contains the Bun runtime 1.4.4, ripgrep and further packages. Their notices follow. OpenCode publishes its own list for its desktop app, of which its program for the command line contains a part.', '',
  '### Bun 1.4.4', '', 'Source: https://github.com/oven-sh/bun', '', '````text', text('bun.md'), '````', '', '### ripgrep', '', 'Source: https://github.com/BurntSushi/ripgrep', '', '```text', text('ripgrep.txt'), '```', '', '### Third-party notices of OpenCode 2.6.7', '', '````text', text('opencode-third-party.md'), '````', '')
parts.push('', '## sherpa-onnx 2.0.4 (voice input)', '', 'Included unmodified. Source: https://github.com/k2-fsa/sherpa-onnx', '', '```text', text('sherpa-onnx.txt'), '```', '', '### ONNX Runtime, a part of sherpa-onnx', '', 'Source: https://github.com/microsoft/onnxruntime', '', '```text', text('onnxruntime.txt'), '```', '',
  '## Not included: the model for speech', '', 'Whisper by OpenAI: MIT. It is only downloaded when a user turns on voice input. Source: https://github.com/openai/whisper, in the form of https://huggingface.co/csukuangfj', '')
writeFileSync('THIRD_PARTY_NOTICES.md', parts.join('\n').replaceAll('\r\n', '\n').replaceAll('\r', '\n'))
console.log(`${seen.size} package notices written`)
