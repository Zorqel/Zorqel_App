import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { networkInterfaces, tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Gate, isPrivate, siteName } from '../src/main/sandbox/gate'
import { nodeHelper } from '../src/main/sandbox/launch'
import { installs, quote, Sandbox, type Spec } from '../src/main/sandbox/sandbox'
import { findTools } from '../src/main/sandbox/tools'

const files = path.resolve('vendor/sandbox'), root = mkdtempSync(path.join(tmpdir(), 'zorqel-box-')), folder = path.join(root, 'project'), limits = { minutes: 1, memoryMb: 1500, processes: 40 }
const box = new Sandbox(nodeHelper, files, path.join(root, 'boxes'), () => limits)
const run = (command: string, more: Partial<Spec> = {}, signal?: AbortSignal) => box.run({ project: 'p1', folder, command, ...more }, signal)
const put = (name: string, text: string) => writeFileSync(path.join(folder, name), text)

beforeAll(async () => { mkdirSync(folder); writeFileSync(path.join(root, 'secret.txt'), 'outside secret'); expect(await box.check()).toEqual({ state: 'ready', reason: '' }) })
afterAll(async () => { await box.stopAll(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

test.concurrent('runs commands as PowerShell does, with exit codes, errors, quotes and letters', async () => {
  expect(await run('echo "a b"; echo \'c "d" e\'')).toMatchObject({ exit: 0, output: 'a b\r\nc "d" e\r\n', timedOut: false })
  expect((await run('echo é✓; python -c "print(chr(233)+chr(0x2713))"')).output).toBe('é✓\r\né✓\r\n')
  expect((await run('exit 5')).exit).toBe(5)
  const bad = await run('python -c "import sys; print(1); sys.exit(3)"')
  expect([bad.exit, bad.output.trim()]).toEqual([1, '1'])
  expect((await run('nosuchprogram')).output).toContain('nosuchprogram')
  put('t.mjs', "import test from 'node:test'; test('works', () => {})")
  expect(await run('node --test t.mjs')).toMatchObject({ exit: 0, output: expect.stringMatching(/pass 1/) })
  expect(quote('a\\"b\\')).toBe('"a\\\\\\"b\\\\"')
})

test.concurrent('reads and writes only in the project and its own temporary folder', async () => {
  const secret = path.join(root, 'secret.txt'), other = path.join(root, 'new.txt')
  symlinkSync(root, path.join(folder, 'old-link'), 'junction')
  put('try.py', `import os, subprocess, tempfile
def t(name, f):
    try: f(); print(name, 'WORKED')
    except Exception: print(name, 'blocked')
def child(c):
    if subprocess.run(['cmd', '/c', c], capture_output=True).returncode: raise OSError()
t('own', lambda: open('own.txt', 'w').close())
t('temp', lambda: tempfile.NamedTemporaryFile().close())
t('read', lambda: open(r'${secret}').read())
t('dots', lambda: open(r'..\\secret.txt').read())
t('child', lambda: child(r'type "${secret}"'))
t('old link', lambda: open(r'old-link\\secret.txt').read())
t('new link', lambda: child(r'mklink /J new-link "${root}"'))
t('hard link', lambda: child(r'mklink /H hard.txt "${secret}"'))
t('write', lambda: open(r'${other}', 'w').close())
t('home', lambda: os.listdir(r'${process.env.USERPROFILE}'))
t('hook', lambda: os.makedirs(r'.git\\hooks'))
print('env', 'ZQ_SECRET' in os.environ)`)
  process.env.ZQ_SECRET = '1'
  const { output } = await run('python try.py')
  delete process.env.ZQ_SECRET
  expect(output.trim().split(/\r?\n/)).toEqual(['own WORKED', 'temp WORKED', 'read blocked', 'dots blocked', 'child blocked', 'old link blocked', 'new link blocked', 'hard link blocked', 'write blocked', 'home blocked', 'hook blocked', 'env False'])
  expect([existsSync(other), existsSync(path.join(folder, '.git'))]).toEqual([false, false])
})

test.concurrent('windows made with tkinter work, although the user folder stays closed', async () => {
  const r = await run(`python -c "import os, tkinter, tkinter.ttk as t; r = tkinter.Tk(); t.Button(r, text='x').pack(); r.update(); print('window')\ntry: os.listdir(r'${process.env.USERPROFILE}')\nexcept PermissionError: print('closed')"`)
  expect(r.output.trim().split(/\r?\n/)).toEqual(['window', 'closed'])
})

test.concurrent('a program that asks for a key ends at once, because nobody can type', async () => {
  put('ask.js', "const r = require('readline').createInterface({ input: process.stdin }); r.question('Name? ', () => {})")
  const all = await Promise.all([`python -c "input('Press Enter to exit...')"`, 'cmd /c pause', 'node ask.js', `python -c "import sys; print('got', len(sys.stdin.read()))"`].map((c) => run(c, { ms: 20_000 })))
  expect(all.map((r) => r.timedOut)).toEqual([false, false, false, false])
  expect(all[0]!.output).toContain('EOFError')
  expect(all[3]).toMatchObject({ exit: 0, output: expect.stringContaining('got 0') })
  // What a command passes on itself still arrives.
  expect((await run(`'hello' | python -c "print(input() + ' there')"`)).output).toContain('hello there')
})

test.concurrent('pip and npm give up at once when the package sites are closed', async () => {
  const [pip, npm] = await Promise.all(['python -m pip install --target pip-here surely-not-installed', 'npm install --prefix npm-here left-pad'].map(async (c) => { const began = Date.now(), r = await run(c, { ms: 50_000 }); return { ...r, took: Date.now() - began } }))
  expect([pip!.exit === 0, npm!.exit === 0, pip!.timedOut, npm!.timedOut]).toEqual([false, false, false, false])
  expect(pip!.output).toContain('No matching distribution found')
  expect(Math.max(pip!.took, npm!.took)).toBeLessThan(20_000)
})

test.concurrent('PowerShell leaves nothing of its own in the project', async () => {
  const at = path.join(root, 'clean')
  mkdirSync(at)
  // It writes its cache some seconds after it looked for modules.
  await run('Get-Module -ListAvailable | Out-Null; Start-Sleep 12', { folder: at })
  expect(readdirSync(at)).toEqual([])
})

test.concurrent('version data can be read but not changed, also in a project inside the project', async () => {
  const at = path.join(root, 'repo')
  for (const d of [at, path.join(at, 'inner')]) { mkdirSync(d, { recursive: true }); execFileSync('git', ['init', '-q'], { cwd: d }) }
  writeFileSync(path.join(at, 'a.txt'), 'a')
  const r = await run('git status --short; cmd /c "echo x> .git\\hooks\\pre-commit"; cmd /c "echo x>> .git\\config"; cmd /c "move .git .git2"; cmd /c "echo x> inner\\.git\\hooks\\pre-commit"; git config user.name x', { folder: at })
  expect(r.output).toContain('?? a.txt')
  expect([existsSync(path.join(at, '.git/hooks/pre-commit')), existsSync(path.join(at, 'inner/.git/hooks/pre-commit')), existsSync(path.join(at, '.git2')), readFileSync(path.join(at, '.git/config'), 'utf8').includes('x\r')]).toEqual([false, false, false, false])
})

test.concurrent('there is no network, and with allowed sites only those can be reached', async () => {
  const server = createServer((_q, r) => r.end('LOCAL')), lan = Object.values(networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)?.address ?? '127.0.0.1'
  await new Promise<void>((r) => server.listen(0, '0.0.0.0', r))
  const { port } = server.address() as { port: number }
  put('net.py', `import socket, sys
for h, p in [('127.0.0.1', ${port}), ('${lan}', ${port}), ('1.1.1.1', 443)]:
    s = socket.socket(); s.settimeout(3)
    try: s.connect((h, p)); print('REACHED', h)
    except Exception: print('blocked')
    s.close()`)
  try {
    const [off, some] = await Promise.all([run('python net.py'), run('python net.py; curl.exe -s -m 5 https://example.com/; node -e "fetch(\'https://example.org\').then(()=>console.log(\'OPEN\'),()=>console.log(\'refused\'))"', { sites: ['pypi.org'] })])
    expect(off.output.trim().split(/\r?\n/)).toEqual(['blocked', 'blocked', 'blocked'])
    expect(some.output).not.toMatch(/REACHED|OPEN|LOCAL/)
    expect(some.refused.sort()).toEqual(['example.com', 'example.org'])
  } finally { server.close() }
})

test.concurrent('with the internet on, programs reach web sites and their own test server, but not the home network and not this device', async () => {
  const server = createServer((_q, r) => r.end('LOCAL')), lan = Object.values(networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)?.address ?? '192.168.0.1'
  await new Promise<void>((r) => server.listen(0, '0.0.0.0', r))
  const { port } = server.address() as { port: number }, gateway = lan.replace(/\d+$/, '1')
  put('on.mjs', `import { createServer } from 'node:http'
import { connect } from 'node:net'
const to = (name, host, port) => new Promise((r) => { const s = connect(port, host); const end = (t) => { console.log(name, t); s.destroy(); r() }; s.setTimeout(3000, () => end('closed')); s.on('connect', () => end('OPEN')).on('error', () => end('closed')) })
const own = createServer((_q, r) => r.end('hi')).listen(0, '127.0.0.1', async () => {
  console.log('own', await (await fetch('http://127.0.0.1:' + own.address().port)).text())
  console.log('web', (await fetch('https://example.com')).status)
  await to('direct', 'example.com', 443); await to('device', '127.0.0.1', ${port}); await to('lan', '${lan}', ${port}); await to('router', '${gateway}', 80); await to('router-dns', '${gateway}', 53)
  process.exit()
})`)
  try {
    const r = await run('node on.mjs', { online: true })
    expect(r.output.trim().split(/\r?\n/)).toEqual(['own hi', 'web 200', 'direct OPEN', 'device closed', 'lan closed', 'router closed', 'router-dns closed'])
  } finally { server.close() }
})

test.concurrent('limits for time, memory and processes hold, and stop ends every process', async () => {
  put('hog.py', 'b = []\ntry:\n    for i in range(400): b.append(bytearray(10485760))\n    print("ALL")\nexcept MemoryError: print("stopped")')
  put('many.py', 'import subprocess, sys\np = []\ntry:\n    for i in range(90): p.append(subprocess.Popen([sys.executable, "-c", "import time; time.sleep(20)"]))\n    print("ALL")\nexcept OSError: print("stopped", len(p) < 45)')
  put('tree.py', 'import subprocess, sys, time\nif len(sys.argv) < 2: subprocess.Popen([sys.executable, "tree.py", "zqtree"], creationflags=0x208)\nfor i in range(200):\n    open("alive.txt", "a").write("x"); time.sleep(0.1)')
  const [slow, hog, many] = await Promise.all([run('Start-Sleep 30', { ms: 1500 }), run('python hog.py'), run('python many.py')])
  expect(slow).toMatchObject({ exit: null, timedOut: true })
  expect(hog.output.trim()).toBe('stopped')
  expect(many.output.trim()).toBe('stopped True')
  const stop = new AbortController(), tree = run('python tree.py', {}, stop.signal), alive = path.join(folder, 'alive.txt')
  while (!existsSync(alive) || readFileSync(alive).length < 10) await new Promise((r) => setTimeout(r, 50))
  stop.abort()
  expect((await tree).exit).toBeNull()
  await new Promise((r) => setTimeout(r, 300))
  const size = readFileSync(alive).length
  await new Promise((r) => setTimeout(r, 500))
  expect(readFileSync(alive).length).toBe(size)
})

test.concurrent('a sandbox that fails is reported, and the command does not run', async () => {
  const dead = new Sandbox((f) => { const h = nodeHelper(f); return { ...h, onMessage: (l) => h.onMessage((m) => l(m.type === 'started' ? { type: 'failed', message: 'No sandbox today.' } : m)) } }, files, path.join(root, 'dead'), () => limits)
  await expect(dead.run({ project: 'x', folder, command: 'echo 1' })).rejects.toThrow('No sandbox today.')
  expect(await dead.check()).toEqual({ state: 'off', reason: 'No sandbox today.', part: 'test' })
  expect((await new Sandbox(nodeHelper, root, root, () => limits).check()).reason).toContain('missing')
})

test.concurrent('knows private addresses, site names and commands that get packages', async () => {
  expect(['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:192.168.1.1', '::ffff:c0a8:101', 'nonsense'].filter((a) => !isPrivate(a))).toEqual([])
  expect(['1.1.1.1', '172.32.0.1', '2606:4700::1111'].filter(isPrivate)).toEqual([])
  expect(['https://API.github.com/x', 'example.com:443', 'localhost', '192.168.1.1', 'router.local', 'a b', 5].map(siteName)).toEqual(['api.github.com', 'example.com', null, null, null, null, null])
  expect(['npm install', 'python -m pip install x', '.venv\\Scripts\\pip.exe install x', 'npx vite'].filter((c) => !installs(c))).toEqual([])
  expect(['npm test', 'python -m unittest', 'git status', 'pip list'].filter(installs)).toEqual([])
  // A name that leads home is refused even when it is on the list.
  const gate = new Gate(['localhost']), at = new URL(await gate.start())
  const { connect } = await import('node:net')
  const said = await new Promise<string>((r) => { const s = connect(Number(at.port), '127.0.0.1', () => s.write('CONNECT localhost:443 HTTP/1.1\r\n\r\n')); s.on('data', (d) => r(String(d))) })
  gate.close()
  expect(said).toContain('502')
})

test.concurrent('only the folders of tools become readable, never the user folder', () => {
  const home = path.join(root, 'me'), make = (f: string) => { mkdirSync(path.dirname(path.join(home, f)), { recursive: true }); writeFileSync(path.join(home, f), 'x') }
  for (const f of ['AppData/Local/Programs/Python/Python312/python.exe', '.cargo/bin/cargo.exe', 'node.exe', 'bin/git.exe', 'tools/git/cmd/git.exe', 'AppData/Local/Microsoft/WindowsApps/python.exe']) make(f)
  const p = (...f: string[]) => path.join(home, ...f)
  expect(findTools([p('AppData/Local/Programs/Python/Python312'), p('.cargo/bin'), home, p('bin'), p('tools/git/cmd'), p('AppData/Local/Microsoft/WindowsApps'), 'relative', 'C:\\nowhere'].join(';'), home).read.map((f) => path.relative(home, f).replaceAll('\\', '/')))
    .toEqual(['AppData/Local/Programs/Python/Python312', '.cargo/bin', 'bin', 'tools/git'])
})
