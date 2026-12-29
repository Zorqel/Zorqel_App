// Collects the few files of Microsoft's MXC that Zorqel needs, checks them, and builds the relay. Usage: npm run sandbox
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, readdirSync } from 'node:fs'
import path from 'node:path'

const from = path.resolve('node_modules'), to = path.resolve('vendor/sandbox'), modules = path.join(to, 'node_modules')
const VERSIONS = { '@microsoft/mxc-sdk': '1.3.0', koffi: '3.6.0', '@koromix/koffi-win32-x64': '3.6.0', semver: '7.8.6' }
// Also in src/main/sandbox/sandbox.ts.
const HASHES = {
  '@microsoft/mxc-sdk/bin/x64/mxc_ffi.dll': '0d62024eff85addabefce4709e470c07981b298dedbc9cf8aebfe10c26574576',
  '@koromix/koffi-win32-x64/win32_x64/koffi.node': '9b218f4be2565231164c16f4d9b06d36f55b70ba05d4cbffad9e1c17226f7142'
}
for (const [name, wanted] of Object.entries(VERSIONS)) {
  const { version } = JSON.parse(readFileSync(path.join(from, name, 'package.json'), 'utf8'))
  if (version !== wanted) throw new Error(`${name} is ${version}, but ${wanted} was tested.`)
}
rmSync(to, { recursive: true, force: true })
const copy = (name, only) => cpSync(path.join(from, name), path.join(modules, name), {
  recursive: true, filter: (f) => { const rest = path.relative(path.join(from, name), f).replaceAll('\\', '/'); return rest === '' || (!/\.(map|d\.ts|md)$|^(doc|vendor|lib)(\/|$)/.test(rest) || /licen[cs]e/i.test(rest)) && only(rest) }
})
copy('@microsoft/mxc-sdk', (f) => !f.startsWith('bin/') || f === 'bin/x64' || f === 'bin/x64/mxc_ffi.dll')
copy('koffi', () => true)
copy('@koromix/koffi-win32-x64', () => true)
copy('semver', () => true)
for (const [file, hash] of Object.entries(HASHES)) if (createHash('sha256').update(readFileSync(path.join(modules, file))).digest('hex') !== hash) throw new Error(`${file} is not the expected file.`)
cpSync('sandbox/helper.mjs', path.join(to, 'helper.mjs'))
// The compiler is a part of every Windows 10 and 11.
const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
if (!existsSync(csc)) throw new Error('The .NET Framework compiler of Windows was not found.')
mkdirSync(path.join(to, 'relay'), { recursive: true })
execFileSync(csc, ['-nologo', '-optimize', '-platform:x64', `-out:${path.join(to, 'relay', 'zorqel-relay.exe')}`, '-r:System.Drawing.dll', path.resolve('sandbox/Relay.cs'), path.resolve('sandbox/Stage.cs')], { stdio: 'inherit' })
execFileSync(csc, ['-nologo', '-optimize', '-platform:x64', `-out:${path.join(to, 'relay', 'zorqel-desk.exe')}`, path.resolve('sandbox/Desk.cs')], { stdio: 'inherit' })
execFileSync(csc, ['-nologo', '-optimize', '-platform:x64', '-target:winexe', `-out:${path.join(to, 'zorqel-guard.exe')}`, path.resolve('sandbox/Guard.cs'), path.resolve('sandbox/Mute.cs')], { stdio: 'inherit' })
const size = (d) => readdirSync(d, { withFileTypes: true, recursive: true }).reduce((n, f) => n + (f.isFile() ? statSync(path.join(f.parentPath, f.name)).size : 0), 0)
console.log(`Sandbox files are in place (${(size(to) / 1e6).toFixed(1)} MB).`)
