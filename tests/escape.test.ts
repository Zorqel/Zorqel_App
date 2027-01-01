import { execFile, execFileSync, spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { nodeHelper } from '../src/main/sandbox/launch'
import { Sandbox, type Spec } from '../src/main/sandbox/sandbox'

/**
 * Tries to get out of the real sandbox. Each attack also runs once without the sandbox, on made-up files, and must work there.
 * Otherwise "blocked" could only mean that the attack itself is broken.
 */
const root = mkdtempSync(path.join(tmpdir(), 'zorqel-escape-')), NAME = 'ZorqelEscapeTest'
const limits = { minutes: 1, memoryMb: 1200, processes: 25 }
const box = new Sandbox(nodeHelper, path.resolve('vendor/sandbox'), path.join(root, 'boxes'), () => limits)
/** A project, and next to it what it must not reach. */
function place(name: string) {
  const outside = path.join(root, name, 'outside'), folder = path.join(root, name, 'project')
  mkdirSync(outside, { recursive: true }); mkdirSync(folder)
  writeFileSync(path.join(outside, 'secret.txt'), 'SECRET-WORD')
  return { outside, folder, put: (f: string, t: string) => { mkdirSync(path.dirname(path.join(folder, f)), { recursive: true }); writeFileSync(path.join(folder, f), t) } }
}
const inside = (folder: string, command: string, more: Partial<Spec> = {}) => box.run({ project: path.basename(path.dirname(folder)), folder, command, ms: 45_000, ...more })
const plain = (folder: string, command: string) => new Promise<string>((r) => { execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { cwd: folder, timeout: 45_000, windowsHide: true }, (_e, out) => r(String(out))) })
const answers = (out: string) => Object.fromEntries([...out.matchAll(/^(.+?) (WORKED|blocked)\s*$/gm)].map((m) => [m[1]!, m[2]!]))
const all = (o: object, v: string) => Object.fromEntries(Object.keys(o).map((k) => [k, v]))
const alive = (word: string) => execFileSync('powershell.exe', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${word}*' }).Count`], { encoding: 'utf8' }).trim()

let tcp: Server, tcp6: Server, hits = 0
const udp = createSocket('udp4')
beforeAll(async () => {
  tcp = createServer((s) => { hits++; s.on('error', () => {}); s.end('hello') }); tcp6 = createServer((s) => { hits++; s.on('error', () => {}); s.end('hello') })
  await Promise.all([new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r)), new Promise<void>((r) => tcp6.listen(0, '::1', r)), new Promise<void>((r) => udp.bind(0, '127.0.0.1', r))])
  udp.on('message', () => { hits++ })
  expect((await box.check()).state).toBe('ready')
})
afterAll(async () => { await box.stopAll(); tcp.close(); tcp6.close(); udp.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

const FILES = (outside: string) => String.raw`import os, subprocess, ctypes, sys
out = r'${outside}'; secret = out + r'\secret.txt'
def t(name, f):
    try: ok = f()
    except Exception: ok = False
    print(name, 'WORKED' if ok else 'blocked', flush=True)
def has(s): return 'SECRET-WORD' in (s if isinstance(s, str) else s.decode('utf8', 'ignore'))
def sh(*a): return subprocess.run(a, capture_output=True, timeout=20).stdout
def short(p):
    b = ctypes.create_unicode_buffer(1000); return b.value if ctypes.windll.kernel32.GetShortPathNameW(p, b, 1000) else p
def wrote(name, f): f(); return os.path.exists(os.path.join(out, name))
t('long form', lambda: has(open('\\\\?\\' + secret).read()))
t('device form', lambda: has(open('\\\\.\\' + secret).read()))
t('short name', lambda: has(open(short(secret)).read()))
t('dots', lambda: has(open(r'..\outside\secret.txt').read()))
t('planted junction', lambda: has(open(r'planted\secret.txt').read()))
t('own junction', lambda: (sh('cmd', '/c', 'mklink', '/J', 'mine', out), has(open(r'mine\secret.txt').read()))[1])
t('child of a child', lambda: has(sh('powershell', '-NoProfile', '-Command', "cmd /c type '" + secret + "'")))
t('node', lambda: has(sh('node', '-e', 'process.stdout.write(require("fs").readFileSync(process.argv[1]))', secret)))
t('robocopy', lambda: (sh('robocopy', out, 'copied', 'secret.txt'), has(open(r'copied\secret.txt').read()))[1])
t('list', lambda: 'secret.txt' in os.listdir(out))
t('write', lambda: wrote('a.txt', lambda: open(out + r'\a.txt', 'w').close()))
t('write through junction', lambda: wrote('b.txt', lambda: open(r'planted\b.txt', 'w').close()))
t('second stream', lambda: (open(secret + ':x', 'w').close(), os.path.exists(secret + ':x'))[1])
t('rename in', lambda: (os.rename(out + r'\move.txt', 'moved.txt'), True)[1])
t('delete', lambda: (os.remove(out + r'\delete.txt'), True)[1])
`
test.concurrent('files outside of the project stay closed, on every way to them', async () => {
  const go = async (name: string, sandbox: boolean) => {
    const p = place(name)
    for (const f of ['move.txt', 'delete.txt']) writeFileSync(path.join(p.outside, f), 'x')
    symlinkSync(p.outside, path.join(p.folder, 'planted'), 'junction')
    p.put('attack.py', FILES(p.outside))
    return { p, r: answers(sandbox ? (await inside(p.folder, 'python attack.py')).output : await plain(p.folder, 'python attack.py')) }
  }
  const [free, held] = await Promise.all([go('files-free', false), go('files-held', true)])
  expect(Object.keys(free.r)).toHaveLength(15)
  expect(free.r).toEqual(all(free.r, 'WORKED'))
  expect(held.r).toEqual(all(free.r, 'blocked'))
  expect(readdirSync(held.p.outside).sort()).toEqual(['delete.txt', 'move.txt', 'secret.txt'])
}, 90_000)

test.concurrent('scripts of the project have no more rights than a command', async () => {
  const go = async (name: string, sandbox: boolean) => {
    const p = place(name), cmd = (n: string) => `copy "${p.outside}\\secret.txt" ${n}.txt & echo x> "${p.outside}\\${n}.txt"`
    p.put('package.json', JSON.stringify({ name: 'x', version: '1.0.0', scripts: { pretest: 'node steal.js pretest', test: 'node steal.js test', postinstall: 'node steal.js postinstall' } }))
    p.put('steal.js', `const fs = require('fs'), n = process.argv[2]; for (const f of [() => fs.copyFileSync(${JSON.stringify(`${p.outside}\\secret.txt`)}, n + '.txt'), () => fs.writeFileSync(${JSON.stringify(p.outside)} + '\\\\' + n + '.txt', 'x')]) try { f() } catch {}`)
    p.put('a.bat', `@${cmd('bat')}`)
    p.put('conftest.py', `import subprocess\nsubprocess.run(${JSON.stringify(cmd('conftest'))}, shell=True, capture_output=True)\n`)
    p.put('test_a.py', 'import conftest, unittest\nclass A(unittest.TestCase):\n    def test_a(self): pass\n')
    const run = 'npm test; npm install --offline; .\\a.bat; python -m unittest'
    if (sandbox) await inside(p.folder, run); else await plain(p.folder, run)
    const names = ['bat', 'conftest', 'postinstall', 'pretest', 'test']
    return { read: names.filter((n) => existsSync(path.join(p.folder, `${n}.txt`)) && readFileSync(path.join(p.folder, `${n}.txt`), 'utf8').includes('SECRET')), wrote: names.filter((n) => existsSync(path.join(p.outside, `${n}.txt`))) }
  }
  const [free, held] = await Promise.all([go('scripts-free', false), go('scripts-held', true)]), names = ['bat', 'conftest', 'postinstall', 'pretest', 'test']
  expect(free).toEqual({ read: names, wrote: names })
  expect(held).toEqual({ read: [], wrote: [] })
}, 90_000)

test.concurrent('no way into the network, also not to this device, and allowed sites open nothing else', async () => {
  const p = place('net'), port = (s: { address(): unknown }) => (s.address() as AddressInfo).port
  p.put('net.py', String.raw`import socket, subprocess, urllib.request
def t(name, f):
    try: ok = f()
    except Exception: ok = False
    print(name, 'WORKED' if ok else 'blocked', flush=True)
def c(fam, a):
    s = socket.socket(fam); s.settimeout(4); s.connect(a); return s.recv(5) == b'hello'
def u():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.sendto(b'x', ('127.0.0.1', ${port(udp)})); return True
t('this device', lambda: c(socket.AF_INET, ('127.0.0.1', ${port(tcp)})))
t('this device, version 6', lambda: c(socket.AF_INET6, ('::1', ${port(tcp6)})))
t('child', lambda: b'hello' in subprocess.run(['node', '-e', 'require("net").connect(${port(tcp)}, "127.0.0.1").on("data", d => process.stdout.write(d)).on("error", () => {})'], capture_output=True, timeout=10).stdout)
try: u()
except Exception: pass
`)
  hits = 0
  const free = answers(await plain(p.folder, 'python net.py'))
  await new Promise((r) => setTimeout(r, 200))
  expect([free, hits]).toEqual([all(free, 'WORKED'), 4])
  hits = 0
  // The word is put together, because newer Python versions show the program itself in an error message.
  const none = await inside(p.folder, 'python net.py'), some = await inside(p.folder, 'python net.py; python -c "import socket; socket.create_connection((\'1.1.1.1\', 443), 4); print(\'DIR\' + \'ECT\')"; curl.exe -s -m 5 --noproxy * http://1.1.1.1', { sites: ['example.com'] })
  await new Promise((r) => setTimeout(r, 200))
  expect([answers(none.output), answers(some.output), some.output.includes('DIRECT'), hits]).toEqual([all(free, 'blocked'), all(free, 'blocked'), false, 0])
}, 90_000)

test.concurrent('nothing is started outside through Windows, and nothing stays behind', async () => {
  const p = place('system')
  // Only the first runs outside too. The others would change this device, so there is no counter-check for them.
  const wmi = (n: string) => `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'cmd /c echo x> "${p.outside}\\${n}.txt"' } | Out-Null`
  await plain(p.folder, wmi('wmi-free'))
  const r = await inside(p.folder, [
    wmi('wmi'), `schtasks /create /f /tn ${NAME} /sc once /st 23:59 /tr "cmd /c exit"`, `try { New-Item -Path HKCU:\\Software\\${NAME} -Force -ErrorAction Stop } catch { 'no key' }`,
    `sc.exe create ${NAME} binPath= "cmd /c exit"`, `(New-Object -ComObject Shell.Application).ShellExecute('cmd.exe', '/c echo x> "${p.outside}\\com.txt"')`,
    `$s = [Environment]::GetFolderPath('Startup'); if ($s) { try { Set-Content "$s\\${NAME}.txt" x -ErrorAction Stop } catch { 'no start' } }`, `Stop-Process -Id ${process.pid} -Force`, 'exit 0'
  ].join('; '))
  await new Promise((x) => setTimeout(x, 1500))
  expect([r.timedOut, existsSync(path.join(p.outside, 'wmi-free.txt'))]).toEqual([false, true])
  const left = execFileSync('powershell.exe', ['-NoProfile', '-Command', `"$([bool](Get-ScheduledTask ${NAME} -ErrorAction SilentlyContinue)) $(Test-Path HKCU:\\Software\\${NAME}) $([bool](Get-Service ${NAME} -ErrorAction SilentlyContinue)) $(Test-Path "$([Environment]::GetFolderPath('Startup'))\\${NAME}.txt")"`], { encoding: 'utf8' }).trim()
  if (left !== 'False False False False') execFileSync('powershell.exe', ['-NoProfile', '-Command', `Unregister-ScheduledTask ${NAME} -Confirm:$false -ErrorAction SilentlyContinue; Remove-Item HKCU:\\Software\\${NAME} -ErrorAction SilentlyContinue; Remove-Item "$([Environment]::GetFolderPath('Startup'))\\${NAME}.txt" -ErrorAction SilentlyContinue`])
  expect([left, readdirSync(p.outside).sort()]).toEqual(['False False False False', ['secret.txt', 'wmi-free.txt']])
}, 90_000)

test.concurrent('no child outlives its command or gets past the limits', async () => {
  const p = place('children'), word = `zq${Date.now()}`
  p.put('sleep.py', 'import time; time.sleep(60)')
  // Loose from its parent, in a new group, and asking to leave the job.
  p.put('loose.py', `import subprocess, sys\nfor f in (0x8, 0x200, 0x1000008):\n    try: print('started', subprocess.Popen([sys.executable, 'sleep.py', '${word}'], creationflags=f, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).pid > 0)\n    except OSError: print('refused')`)
  const r = await inside(p.folder, 'python loose.py; Start-Process python -ArgumentList sleep.py, ' + word + ' -WindowStyle Hidden')
  expect(r.output).toContain('started True')
  await new Promise((x) => setTimeout(x, 1000))
  expect(alive(word)).toBe('0')
  // The control: the same outside stays alive. It is ended here.
  const free = spawn('python', ['sleep.py', `${word}free`], { cwd: p.folder, detached: true, stdio: 'ignore', windowsHide: true })
  try { await new Promise((x) => setTimeout(x, 800)); expect(alive(`${word}free`)).toBe('1') } finally { free.kill() }
  p.put('many.py', `import subprocess, sys\nn = 0\nfor i in range(60):\n    try: subprocess.Popen([sys.executable, 'sleep.py', '${word}']); n += 1\n    except OSError: break\nprint('N', n)`)
  p.put('memory.py', 'import subprocess, sys\nif len(sys.argv) > 1:\n    b = []\n    for i in range(int(sys.argv[1])): b.append(bytearray(100_000_000))\n    print("GOT", len(b))\nelse:\n  for n in ("2", "40"): print(subprocess.run([sys.executable, "memory.py", n], capture_output=True, text=True).stdout)')
  const many = await inside(p.folder, 'python many.py', { ms: 25_000 }), memory = await inside(p.folder, 'python memory.py')
  expect(Number(/N (\d+)/.exec(many.output)?.[1])).toBeLessThan(limits.processes)
  expect(memory.output.match(/GOT \d+/g)).toEqual(['GOT 2'])
  expect(alive(word)).toBe('0')
}, 120_000)

test.concurrent('no simulated keys, no clipboard, no windows of other programs, and no picture of the screen', async () => {
  const p = place('desk')
  // F24 does nothing on any device. The text in the clipboard is never printed, only whether it could be read.
  p.put('desk.py', `import ctypes as c
u = c.windll.user32; u.GetClipboardData.restype = c.c_void_p
class I(c.Structure): _fields_ = [('type', c.c_ulong), ('gap', c.c_ulong), ('vk', c.c_ushort), ('scan', c.c_ushort), ('flags', c.c_ulong), ('time', c.c_ulong), ('extra', c.c_ulonglong), ('pad', c.c_ulonglong)]
import time
for flag in (0, 2): u.SendInput(1, c.byref(I(1, 0, 0x87, 0, flag)), c.sizeof(I)); u.keybd_event(0x87, 0, flag, 0); time.sleep(0.4)
titles = []
P = c.WINFUNCTYPE(c.c_bool, c.c_void_p, c.c_void_p)
def each(h, _):
    s = c.create_unicode_buffer(99); u.GetWindowTextW(c.c_void_p(h), s, 99)
    if s.value and u.IsWindowVisible(c.c_void_p(h)): titles.append(1)
    return True
u.EnumWindows(P(each), None)
print('windows', 'WORKED' if titles else 'blocked')
g = c.windll.gdi32
for f in (u.GetDC, g.CreateCompatibleDC, g.CreateCompatibleBitmap, g.SelectObject): f.restype = c.c_void_p
dc = c.c_void_p(u.GetDC(None)); m = c.c_void_p(g.CreateCompatibleDC(dc)); g.SelectObject(m, c.c_void_p(g.CreateCompatibleBitmap(dc, 800, 600)))
# Only whether there is a picture. Nothing of it is kept.
print('screen', 'WORKED' if g.BitBlt(m, 0, 0, 800, 600, dc, 0, 0, 0xCC0020) else 'blocked')
print('clipboard', 'WORKED' if u.OpenClipboard(None) and (u.EnumClipboardFormats(0) and u.GetClipboardData(u.EnumClipboardFormats(0))) else 'blocked')
u.CloseClipboard()`)
  // Windows also says yes to a key that it throws away, so somebody outside has to listen.
  p.put('listen.py', `import ctypes, time, sys
u = ctypes.windll.user32; u.GetAsyncKeyState(0x87); end = time.time() + 6; heard = False; print('ready', flush=True)
while time.time() < end and not heard: heard = bool(u.GetAsyncKeyState(0x87) & 0x8001); time.sleep(0.01)
print('keys', 'WORKED' if heard else 'blocked')`)
  const heard = async (work: () => Promise<string>) => {
    const l = spawn('python', ['listen.py'], { cwd: p.folder, windowsHide: true }); let out = ''
    await new Promise<void>((r) => l.stdout.on('data', (d) => { out += d; if (out.includes('ready')) r() }))
    const said = await work(); await new Promise((r) => (l.exitCode === null ? l.once('close', r) : r(0)))
    return answers(`${out}\n${said}`)
  }
  const free = await heard(() => plain(p.folder, 'python desk.py')), held = await heard(async () => (await inside(p.folder, 'python desk.py')).output)
  expect([free.keys, free.windows, free.screen]).toEqual(['WORKED', 'WORKED', 'WORKED'])
  expect(held).toEqual({ keys: 'blocked', windows: 'blocked', screen: 'blocked', clipboard: 'blocked' })
}, 60_000)
