import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BlobStore, Checkpoint, LIMITS } from '../src/main/brain/checkpoint'

let root: string, folder: string, blobs: BlobStore, file: string
const p = (...a: string[]) => path.join(folder, ...a)
const put = (name: string, text: string | Buffer) => { mkdirSync(path.dirname(p(name)), { recursive: true }); writeFileSync(p(name), text) }
/** Every name, folder and byte, so "exact" means exact. */
const state = (dir = folder, at = ''): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? [`${at}${e.name}/`, ...state(path.join(dir, e.name), `${at}${e.name}/`)] : [`${at}${e.name} ${createHash('sha256').update(readFileSync(path.join(dir, e.name))).digest('hex')}`]).sort()
const create = () => Checkpoint.create(file, folder, blobs)
/** Runs a change the way a tool does. */
const agent = async (c: Checkpoint, work: () => void) => { await c.observe('user'); c.settle(false); work(); await c.observe('agent'); c.settle(true) }

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'zorqel-undo-'))
  folder = path.join(root, 'project'); file = path.join(root, 'checkpoint.json')
  mkdirSync(folder); blobs = new BlobStore(path.join(root, 'versions'))
  put('a.txt', 'one\r\ntwo\r\n'); put('src/b.js', 'let b = 1\n'); put('src/deep/c.bin', Buffer.from([0, 1, 2, 255])); put('empty.txt', ''); mkdirSync(p('empty-folder'))
})
afterEach(() => { try { chmodSync(p('a.txt'), 0o666) } catch { /* gone */ } rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

describe('undo', () => {
  it('restores the exact state after edits, new files, deletions, moves and removed folders', async () => {
    const before = state(), c = await create()
    await agent(c, () => { put('a.txt', 'one\nTWO\n'); put('new/x/y.txt', 'n'); rmSync(p('src'), { recursive: true }); rmSync(p('empty-folder'), { recursive: true }); renameSync(p('empty.txt'), p('moved.txt')) })
    expect((await c.changes()).map((x) => `${x.status} ${x.file}`)).toEqual(['modified a.txt', 'deleted empty.txt', 'added moved.txt', 'added new/x/y.txt', 'deleted src/b.js', 'deleted src/deep/c.bin'])
    expect(await c.undo(null)).toMatchObject({ kept: [], failed: [] })
    expect(state()).toEqual(before)
    expect(await c.changes()).toEqual([])
  })

  it('keeps uncommitted, untracked and ignored work in a git project, and does not touch .git', async () => {
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=true', ...a], { cwd: folder, encoding: 'utf8', stdio: 'pipe' })
    git('init', '-q'); put('.gitignore', 'ignored.txt\n'); git('add', '.'); git('commit', '-qm', 'x')
    put('a.txt', 'my unsaved work\r\n'); git('add', 'a.txt'); put('a.txt', 'more work\r\n'); put('untracked.txt', 'u'); put('ignored.txt', 'i')
    const before = state(), status = git('status', '--porcelain'), c = await create()
    await agent(c, () => { for (const f of ['a.txt', 'untracked.txt', 'ignored.txt']) put(f, 'agent') })
    await c.undo(null)
    expect(state()).toEqual(before)
    expect(git('status', '--porcelain')).toBe(status)
    expect(c.skipped).toContain('.git/')
  })

  it('never undoes the user\'s own edits', async () => {
    const c = await create()
    await agent(c, () => put('src/b.js', 'agent'))
    put('a.txt', 'user'); put('mine.txt', 'user') // Files the agent did not touch.
    await agent(c, () => put('z.txt', 'agent'))
    put('z.txt', 'user edited the agent\'s file')
    const r = await c.undo(null)
    expect(r).toMatchObject({ restored: ['src/b.js'], kept: ['z.txt'] })
    expect([readFileSync(p('a.txt'), 'utf8'), readFileSync(p('mine.txt'), 'utf8'), readFileSync(p('src/b.js'), 'utf8')]).toEqual(['user', 'user', 'let b = 1\n'])
    expect(readFileSync(p('z.txt'), 'utf8')).toContain('user edited')
    expect(await c.undo(['z.txt'], ['z.txt'])).toMatchObject({ restored: ['z.txt'], kept: [] })
    expect(existsSync(p('z.txt'))).toBe(false)
  })

  it('goes back to the user\'s version when the agent edits a file the user changed during the task', async () => {
    const c = await create()
    put('a.txt', 'user version')
    await agent(c, () => put('a.txt', 'agent version'))
    await c.undo(null)
    expect(readFileSync(p('a.txt'), 'utf8')).toBe('user version')
  })

  it('undoes one file and leaves the others', async () => {
    const c = await create()
    await agent(c, () => { put('a.txt', 'x'); put('src/b.js', 'x') })
    await c.undo(['a.txt'])
    expect(readFileSync(p('a.txt'), 'utf8')).toBe('one\r\ntwo\r\n')
    expect((await c.changes()).map((x) => x.file)).toEqual(['src/b.js'])
  })

  it('handles renames that change only upper and lower case, and a file that replaced a folder', async () => {
    const before = state(), c = await create()
    await agent(c, () => { renameSync(p('a.txt'), p('A.TXT')); rmSync(p('src'), { recursive: true }); put('src', 'now a file') })
    expect(await c.undo(null)).toMatchObject({ failed: [] })
    expect(state()).toEqual(before)
  })

  it('notices an edit that keeps the size and date', async () => {
    const c = await create(), { atime, mtime } = statSync(p('src/b.js'))
    await agent(c, () => { put('src/b.js', 'let b = 2\n'); utimesSync(p('src/b.js'), atime, mtime) })
    expect((await c.changes()).map((x) => x.file)).toEqual(['src/b.js'])
  })

  it('restores read-only files and keeps them read-only', async () => {
    chmodSync(p('a.txt'), 0o444)
    const c = await create()
    await agent(c, () => { chmodSync(p('a.txt'), 0o666); put('a.txt', 'x'); chmodSync(p('a.txt'), 0o444) })
    expect(await c.undo(null)).toMatchObject({ failed: [] })
    expect(readFileSync(p('a.txt'), 'utf8')).toBe('one\r\ntwo\r\n')
    expect(statSync(p('a.txt')).mode & 0o200).toBe(0)
  })

  it('survives a restart, and treats changes from an unclean stop as uncertain', async () => {
    const before = state()
    let c = await create()
    await agent(c, () => put('a.txt', 'agent'))
    c = await Checkpoint.load(file, blobs)
    expect(await c.changes()).toMatchObject([{ file: 'a.txt', conflict: false }])
    await c.observe('user'); c.settle(false)
    put('src/b.js', 'who wrote this?') // The app dies here.
    c = await Checkpoint.load(file, blobs)
    expect(await c.changes()).toMatchObject([{ file: 'a.txt', conflict: false }, { file: 'src/b.js', conflict: true }])
    expect((await c.undo(null)).kept).toEqual(['src/b.js'])
    await c.undo(null, ['src/b.js'])
    expect(state()).toEqual(before)
  })

  it('does not write through a link that replaced a folder', async () => {
    const outside = path.join(root, 'outside'); mkdirSync(outside); writeFileSync(path.join(outside, 'b.js'), 'not yours')
    const c = await create()
    await agent(c, () => { rmSync(p('src'), { recursive: true }); execFileSync('cmd', ['/c', 'mklink', '/J', p('src'), outside]) })
    expect((await c.undo(null)).failed.map((f) => f.file)).toContain('src/b.js')
    expect(readFileSync(path.join(outside, 'b.js'), 'utf8')).toBe('not yours')
  })

  it('leaves files alone that it could not store, and says which', async () => {
    put('big.bin', Buffer.alloc(2000)); put('node_modules/x/i.js', 'x')
    const c = await Checkpoint.create(file, folder, blobs, { ...LIMITS, fileBytes: 1000 })
    await agent(c, () => { put('big.bin', 'small now'); put('a.txt', 'x') })
    expect(c.skipped).toEqual(expect.arrayContaining(['node_modules/']))
    await c.undo(null)
    expect(readFileSync(p('big.bin'), 'utf8')).toBe('small now')
    expect(readFileSync(p('a.txt'), 'utf8')).toBe('one\r\ntwo\r\n')
  })

  it('waits for a file that another program locks for a moment', async () => {
    // Opens the file without sharing, as a virus scanner may do, and lets go after half a second. No commands of PowerShell here:
    // on a new Windows it searches for them first, which takes many seconds.
    const lock = spawn('powershell', ['-NoProfile', '-Command', `$f = [IO.File]::Open('${p('a.txt')}', 'Open', 'Read', 'None'); [Console]::WriteLine('locked'); [Threading.Thread]::Sleep(500); $f.Close()`])
    await new Promise((r) => lock.stdout.once('data', r))
    expect(() => readFileSync(p('a.txt')), 'it is really locked').toThrow()
    const c = await create()
    expect(c.skipped).toEqual([])
    await agent(c, () => put('a.txt', 'agent'))
    await c.undo(null)
    expect(readFileSync(p('a.txt'), 'utf8')).toBe('one\r\ntwo\r\n')
  })

  it('stops when a copy cannot be stored, instead of leaving the file out', async () => {
    writeFileSync(path.join(root, 'blocked'), 'a file where the store wants a folder')
    await expect(Checkpoint.create(file, folder, new BlobStore(path.join(root, 'blocked')))).rejects.toThrow('undo would not be safe')
  })

  it('refuses a folder that is too large instead of promising an undo', async () => {
    await expect(Checkpoint.create(file, folder, blobs, { ...LIMITS, files: 2 })).rejects.toThrow('more than 2 files')
    await expect(Checkpoint.create(file, folder, blobs, { ...LIMITS, bytes: 5 })).rejects.toThrow('2 GB')
  })

  it('does not restore a damaged version', async () => {
    const c = await create()
    await agent(c, () => put('src/b.js', 'x'))
    const hash = createHash('sha256').update('let b = 1\n').digest('hex')
    writeFileSync(path.join(blobs.dir, hash.slice(0, 2), hash), 'damaged')
    expect((await c.undo(null)).failed).toMatchObject([{ file: 'src/b.js' }])
    expect(readFileSync(p('src/b.js'), 'utf8')).toBe('x')
  })

  it('removes stored versions that no checkpoint needs', async () => {
    const c = await create()
    await agent(c, () => put('a.txt', 'agent'))
    await blobs.put(Buffer.from('orphan'))
    const keep = new Set(Checkpoint.hashes(file))
    await blobs.sweep(keep)
    expect(readdirSync(blobs.dir).flatMap((d) => readdirSync(path.join(blobs.dir, d))).sort()).toEqual([...keep].sort())
    expect(await c.undo(null)).toMatchObject({ failed: [] })
  })
})
