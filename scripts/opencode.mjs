// Gets the pinned OpenCode program and checks it. Usage: npm run engine [-- path\to\opencode-windows-x64.zip]
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const VERSION = '2.6.7'
const ZIP = 'f0714eb89b2dc8390b75f1a739f7ac6bd1a873b046db6673672dd9d8d939f1c2'
const EXE = '0cdf1fac4df2697fee155a193063796b4c5fa95ab52afa68599c948c88f3482e' // Also in src/main/brain/opencode.ts.
const dir = path.resolve('vendor/opencode'), exe = path.join(dir, 'opencode.exe')
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

if (existsSync(exe) && hash(exe) === EXE) { console.log(`OpenCode ${VERSION} is in place.`); process.exit() }
mkdirSync(dir, { recursive: true })
let zip = process.argv[2]
if (!zip) {
  const url = `https://github.com/anomalyco/opencode/releases/download/v${VERSION}/opencode-windows-x64.zip`
  console.log(`Downloading ${url} (131 MB)`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`)
  zip = path.join(dir, 'opencode.zip')
  writeFileSync(zip, Buffer.from(await res.arrayBuffer()))
}
if (hash(zip) !== ZIP) throw new Error('The downloaded file is not the expected version.')
execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', path.resolve(zip), '-C', dir, 'opencode.exe'])
if (hash(exe) !== EXE) { rmSync(exe); throw new Error('The unpacked program is not the expected version.') }
if (!process.argv[2]) rmSync(zip)
console.log(`OpenCode ${VERSION} is in place.`)
