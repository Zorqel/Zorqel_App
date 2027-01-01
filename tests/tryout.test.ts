import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { addSource, download, findPictures, refuses, type Get } from '../src/main/brain/downloads'
import { isVisible, judge, readActions } from '../src/main/brain/tryouts'
import { lookAt } from '../src/main/sandbox/pixels'
import { keyCode, Trial, type HiddenPage, type NewPage } from '../src/main/sandbox/trial'
import { testBox } from './box'
import { brainKit, say, write } from './brain-kit'
import type { Play } from './fake-server'

/** A small PNG, made by hand. */
function png(paint: (x: number, y: number) => [number, number, number], w = 40, h = 30): Buffer {
  const crc = (b: Buffer) => { let c = ~0; for (const v of b) { c ^= v; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
  const chunk = (type: string, d: Buffer) => { const b = Buffer.concat([Buffer.from(type), d]), s = Buffer.alloc(4), e = Buffer.alloc(4); s.writeUInt32BE(d.length); e.writeUInt32BE(crc(b)); return Buffer.concat([s, b, e]) }
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2
  const rows = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.from([0, ...Array.from({ length: w }, (_x, x) => paint(x, y)).flat()])))
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

/** Stands for the hidden browser. It loads pages the same way, through the proxy with its password. The real one is in the window tests. */
const fakePage = (seen: string[], news: string[] = []): NewPage => (proxy, port): HiddenPage => {
  let html = '', n = 0
  return {
    open: (url) => new Promise((ok, no) => { seen.push(`open ${url}`); request({ port, path: url, headers: { host: new URL(url).host, 'proxy-authorization': `Basic ${Buffer.from(`${proxy.user}:${proxy.password}`).toString('base64')}` } }, (r) => { r.on('data', (d) => { html += d }); r.on('end', () => (r.statusCode === 200 ? ok() : no(new Error(`status ${r.statusCode}`)))) }).on('error', no).end() }),
    picture: async () => { n++; return png((x, y) => [x * 5, y * 5, n]) },
    key: async (k) => { seen.push(`key ${k}`) }, type: async (t) => { seen.push(`type ${t}`) }, click: async (x, y) => { seen.push(`click ${Math.round(x)} ${Math.round(y)}`) }, hit: async () => null, spots: async () => [], clickText: async (t) => html.includes(t), scroll: async () => {}, resize: async (w, h) => { seen.push(`size ${w} ${h}`) }, pause: async () => { seen.push('still') }, resume: async () => { seen.push('go') },
    news: () => news.splice(0), about: async () => ({ title: /<title>(.*?)</.exec(html)?.[1] ?? '', text: html.replace(/<[^>]*>/g, ' ').trim(), broken: [] }), close: () => { seen.push('closed') }
  }
}

const root = mkdtempSync(path.join(tmpdir(), 'zorqel-try-')), box = testBox(root), none = new AbortController().signal
const project = (id: string, files: Record<string, string>) => { const folder = path.join(root, id); mkdirSync(folder); for (const [f, t] of Object.entries(files)) writeFileSync(path.join(folder, f), t); return { id, folder } }
let k: Awaited<ReturnType<typeof brainKit>>
beforeAll(async () => { k = await brainKit('tryout'); k.app.db.run("UPDATE models SET images = 'unknown'"); expect((await box.check()).state).toBe('ready') })
afterEach(async (ctx) => { await k.after(ctx.task.result?.state === 'fail', ctx.task.name); k.kit.page = null })
afterAll(async () => { await k.close(); await box.stopAll(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

const APP = `using System; using System.Drawing; using System.IO; using System.Windows.Forms;
class A : Form { [STAThread] static void Main() { var f = new Form { Text = "Try me", ClientSize = new Size(300, 200), BackColor = Color.Navy }; var b = new Button { Text = "Go", Bounds = new Rectangle(20, 20, 100, 40), BackColor = Color.White }; var t = new TextBox { Bounds = new Rectangle(20, 100, 200, 30) };
b.Click += delegate { File.AppendAllText("did.txt", "click;"); f.BackColor = Color.Green; }; t.KeyPress += (s, e) => File.AppendAllText("did.txt", e.KeyChar.ToString()); f.KeyPreview = true; f.KeyDown += (s, e) => File.AppendAllText("did.txt", "[" + e.KeyCode + "]"); f.Controls.Add(b); f.Controls.Add(t); Application.Run(f); } }`

describe('trying out a program', () => {
  it('uses a program with a window, unseen, and the user\'s window stays active', async () => {
    const p = project('window', { 'A.cs': APP })
    execFileSync(path.join(process.env.SystemRoot!, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['-nologo', '-target:winexe', '-out:A.exe', 'A.cs'], { cwd: p.folder })
    const { trial, report } = await Trial.start(box, null, p, '.\\A.exe', none)
    expect(report.text).toContain('The program shows a window "Try me"')
    const { width, height } = lookAt(report.shots[0]!.png)!
    expect([width, height]).toEqual([300, 200])
    const next = await trial.act([{ do: 'press', key: 'a' }, { do: 'click', x: 60, y: 40 }, { do: 'wait', ms: 200 }, { do: 'picture' }, { do: 'picture' }, { do: 'click', x: 60, y: 110 }, { do: 'type', text: 'né' }, { do: 'press', key: 'Nonsense' }, { do: 'click', x: 900, y: 5 }], none)
    expect(next.shots[1]!.note).toContain('exactly the same')
    expect(lookAt(next.shots[0]!.png)!.hash).not.toBe(lookAt(report.shots[0]!.png)!.hash)
    expect(next.text).toMatch(/"Nonsense" is not known[\s\S]*300 x 200, so this place is outside/)
    // Nothing of it can be seen: its windows are on a desktop of their own, so there is none on the user's.
    const seen = execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool GetLayeredWindowAttributes(IntPtr h, out int k, out byte a, out int f); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);'
$h = [W.U]::FindWindow([NullString]::Value, 'Try me'); $k = 0; $a = [byte]9; $f = 0; [void][W.U]::GetLayeredWindowAttributes($h, [ref]$k, [ref]$a, [ref]$f); "$($h -ne 0) $a $([W.U]::GetForegroundWindow() -eq $h)"`], { encoding: 'utf8' }).trim()
    expect(seen).toBe('False 9 False')
    await trial.stop()
    expect(execFileSync('cmd', ['/c', 'type did.txt'], { cwd: p.folder, encoding: 'utf8' })).toMatch(/^\[A\]click;/)
    expect(trial.found).toEqual([])
  })

  it('keeps a program with a window still while the model thinks', async () => {
    const p = project('still', { 'C.cs': 'using System; using System.IO; using System.Windows.Forms; class C { [STAThread] static void Main() { var f = new Form { Text = "Clock" }; var t = new Timer { Interval = 50 }; t.Tick += delegate { File.AppendAllText("ticks.txt", "x"); }; t.Start(); Application.Run(f); } }' })
    execFileSync(path.join(process.env.SystemRoot!, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['-nologo', '-target:winexe', '-out:C.exe', 'C.cs'], { cwd: p.folder })
    const { trial, report } = await Trial.start(box, null, p, '.\\C.exe', none), ticks = () => readFileSync(path.join(p.folder, 'ticks.txt')).length
    expect(report.text).toContain('stands still until your next use_test')
    await new Promise((r) => setTimeout(r, 300))
    const before = ticks()
    await new Promise((r) => setTimeout(r, 1500))
    expect(ticks()).toBe(before)
    const next = await trial.act([{ do: 'wait', ms: 500 }, { do: 'picture' }], none)
    expect(ticks() - before).toBeGreaterThan(3)
    expect(next.text).not.toContain('does not react')
    await trial.stop()
  })

  it('clicks where the model points, and does not call a program hung that only stood still', async () => {
    const p = project('clicks', { 'F.cs': 'using System; using System.Drawing; using System.Runtime.InteropServices; using System.Windows.Forms; class F : Form { [DllImport("user32.dll")] static extern bool TrackMouseEvent(ref T t); struct T { public int s, f; public IntPtr h; public int w; } Point at; [STAThread] static void Main() { Application.Run(new F { Text = "Clicks", ClientSize = new Size(600, 400) }); } protected override void OnPaint(PaintEventArgs e) { e.Graphics.FillRectangle(Brushes.Navy, 100, 100, 50, 50); } protected override void WndProc(ref Message m) { long l = m.LParam.ToInt64(); if (m.Msg == 0x200) { at = new Point((short)l, (short)(l >> 16)); var t = new T { s = 24, f = 2, h = Handle }; TrackMouseEvent(ref t); } if (m.Msg == 0x2A3) at = PointToClient(Cursor.Position); if (m.Msg == 0x201) Console.WriteLine("clicked " + at.X + "," + at.Y); base.WndProc(ref m); } }' })
    execFileSync(path.join(process.env.SystemRoot!, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['-nologo', '-out:F.exe', 'F.cs'], { cwd: p.folder })
    const { trial } = await Trial.start(box, null, p, '.\\F.exe', none)
    // Longer than the five seconds after which Windows calls a program hung.
    await new Promise((r) => setTimeout(r, 6500))
    const r = await trial.act([{ do: 'click', x: 300, y: 200 }, { do: 'click', x: 30, y: 20 }], none)
    expect(r.text).toMatch(/clicked 300,200\s+clicked 30,20/)
    expect([r.text.includes('does not react'), trial.found]).toEqual([false, []])
    await trial.stop()
  })

  it('uses a tkinter program: clicks, a list that folds out, and a message', async () => {
    const p = project('tk', { 'a.py': `import tkinter as tk
from tkinter import ttk, messagebox
r = tk.Tk(); r.title('Tk'); r.geometry('300x200')
say = lambda *a: print(*a, flush=True)
b = tk.Button(r, text='Go', command=lambda: say('pressed')); b.place(x=10, y=10, width=80, height=30)
e = tk.Entry(r); e.place(x=10, y=60, width=150, height=24)
e.bind('<KeyRelease>', lambda _: say('text', e.get()))
c = ttk.Combobox(r, values=['Length', 'Weight', 'Heat'], state='readonly'); c.current(0); c.place(x=10, y=100, width=150, height=24)
c.bind('<<ComboboxSelected>>', lambda _: say('chose', c.get()))
m = tk.Button(r, text='Ask', command=lambda: say('answer', messagebox.askyesno('Sure', 'Really?'))); m.place(x=200, y=10, width=80, height=30)
r.mainloop()` })
    const { trial, report } = await Trial.start(box, null, p, 'python a.py', none), before = lookAt(report.shots[0]!.png)!
    expect([before.width, before.height]).toEqual([300, 200])
    const a = await trial.act([{ do: 'click', x: 50, y: 25 }, { do: 'click', x: 80, y: 72 }, { do: 'type', text: '42' }, { do: 'press', key: 'Right' }, { do: 'wait', ms: 300 }], none)
    expect(a.text).toContain('pressed')
    expect(a.text).toContain('text 42')
    const list = await trial.act([{ do: 'click', x: 150, y: 112 }, { do: 'wait', ms: 400 }, { do: 'picture' }], none), open = lookAt(list.shots[0]!.png)!
    expect([open.hash === before.hash, open.width]).toEqual([false, 300])
    if (process.env.ZQ_KEEP) writeFileSync(path.join(process.env.ZQ_KEEP, 'list.png'), list.shots[0]!.png)
    // The list is drawn with its entries, and nothing of the program is on the user's desktop.
    expect(lookAt(list.shots[0]!.png)!.width).toBe(300)
    const open_ = execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public class U { public delegate bool E(IntPtr h, IntPtr l); [DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l); [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int id); [DllImport("user32.dll")] public static extern bool GetLayeredWindowAttributes(IntPtr h, out int k, out byte a, out int f);
public static string Go(int[] ids) { var o = ""; EnumWindows((h, l) => { int id; GetWindowThreadProcessId(h, out id); if (Array.IndexOf(ids, id) >= 0 && IsWindowVisible(h)) { int k, f; byte a; o += GetLayeredWindowAttributes(h, out k, out a, out f) && a == 0 ? "unseen " : "SEEN "; } return true; }, IntPtr.Zero); return o; } }
'@; [U]::Go(@(Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -like '*a.py*' } | ForEach-Object { [int]$_.ProcessId }))`], { encoding: 'utf8' }).trim()
    expect(open_).toBe('')
    // The second entry of the list.
    const chose = await trial.act([{ do: 'click', x: 60, y: 149 }, { do: 'wait', ms: 300 }], none)
    expect(chose.text).toContain('chose Weight')
    // By key as well, which the picture suggests.
    expect((await trial.act([{ do: 'click', x: 150, y: 112 }, { do: 'wait', ms: 300 }, { do: 'press', key: 'Down' }, { do: 'press', key: 'Enter' }, { do: 'wait', ms: 300 }], none)).text).toContain('chose Heat')
    const ask = await trial.act([{ do: 'picture' }, { do: 'click', x: 240, y: 25 }, { do: 'wait', ms: 700 }, { do: 'picture' }], none)
    expect(ask.shots[1]!.note).not.toContain('exactly the same')
    expect((await trial.act([{ do: 'press', key: 'Enter' }, { do: 'wait', ms: 400 }], none)).text).toContain('answer True')
    expect(trial.found).toEqual([])
    await trial.stop()
  })

  it('hides a window also when the program goes back to the user\'s desktop', async () => {
    const p = project('back', { 'w.py': "import tkinter as tk\nr = tk.Tk(); r.title('ZorqelBack'); r.geometry('300x200'); r.after(12000, r.destroy); r.mainloop()", 'a.py': `import ctypes as c, time
class S(c.Structure): _fields_ = [('cb', c.c_ulong), ('r', c.c_wchar_p), ('d', c.c_wchar_p), ('t', c.c_wchar_p), ('n', c.c_ulong * 8), ('w', c.c_ushort * 2), ('p', c.c_void_p * 4)]
s = S(); s.cb = c.sizeof(S); s.d = 'WinSta0\\\\Default'; o = (c.c_void_p * 4)()
print('back', c.windll.kernel32.CreateProcessW(None, c.create_unicode_buffer('python w.py'), None, None, False, 0, None, None, c.byref(s), o), flush=True); time.sleep(10)` })
    const starting = Trial.start(box, null, p, 'python a.py', none)
    const look = () => execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool GetLayeredWindowAttributes(IntPtr h, out int k, out byte a, out int f); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);'
for ($i = 0; $i -lt 80; $i++) { $h = [W.U]::FindWindow([NullString]::Value, 'ZorqelBack'); if ($h -ne 0) { break }; Start-Sleep -Milliseconds 100 }; Start-Sleep -Milliseconds 200; $k = 0; $a = [byte]9; $f = 0; [void][W.U]::GetLayeredWindowAttributes($h, [ref]$k, [ref]$a, [ref]$f); "$($h -ne 0) $a"`], { encoding: 'utf8' }).trim()
    await new Promise((r) => setTimeout(r, 2500))
    expect(look()).toBe('True 0')
    await (await starting).trial.stop()
  })

  it('reports a crash, an error in the output, and a program without a window', async () => {
    const bad = await Trial.start(box, null, project('bad', { 'a.py': 'import sys\nprint("starting")\nraise ValueError("no snake")' }), 'python a.py', none)
    expect(bad.report.text).toMatch(/The program ended with exit code 1[\s\S]*ValueError: no snake/)
    expect(bad.trial.found).toEqual(['The program ended with exit code 1.', 'The output has an error: ValueError: no snake'])
    await bad.trial.stop()
    const good = await Trial.start(box, null, project('good', { 'a.py': 'print("42")' }), 'python a.py', none)
    expect([good.report.text, good.trial.found]).toEqual([expect.stringContaining('42'), []])
    await good.trial.stop()
  })

  it('opens the website of a program, and a page that is only a file', async () => {
    const port = 20_000 + Math.floor(Math.random() * 20_000), seen: string[] = [], p = project('web', { 'index.html': '<title>Dubai</title><h1>Menu</h1>', 's.mjs': `import http from 'node:http'; http.createServer((q, r) => r.end('<title>Shop</title><button>Buy</button>')).listen(${port}, 'localhost')` })
    const { trial, report } = await Trial.start(box, fakePage(seen, ['error: x is not defined']), p, 'node s.mjs', none)
    expect(report.text).toMatch(/title "Shop"[\s\S]*x is not defined/)
    expect(trial.found).toEqual(['The page reported: error: x is not defined'])
    const next = await trial.act([{ do: 'click', text: 'Buy' }, { do: 'click', text: 'Sell' }, { do: 'press', key: 'Enter' }, { do: 'click', x: 20, y: 15 }], none)
    expect(next.text).toContain('Nothing with the text "Sell"')
    await trial.stop()
    expect(seen).toEqual([`open http://localhost:${port}/`, 'still', 'go', 'key Enter', 'click 500 500', 'still', 'closed'])
    const page = await Trial.start(box, fakePage([]), p, 'index.html', none)
    expect(page.report.text).toContain('title "Dubai"')
    await page.trial.stop()
    await expect(Trial.start(box, fakePage([]), p, '../x.html', none)).rejects.toThrow('does not exist')
  })
})

const start = (projectId: string, text = 'Make it.') => k.brain.start({ projectId, modelRef: k.main, text }).id
const call = (tool: string, args: object): Play => ({ tool, args } as Play)
const checks = ['There is a menu', 'It has a title'], begin = call('start_test', { command: 'index.html', checks }), end = (a: string, b = 'met') => call('finish_test', { results: [{ number: 1, result: a, proof: 'I saw it.' }, { number: 2, result: b, proof: b === 'met' ? 'The title is there.' : '' }] })

describe('a task whose result can be seen', () => {
  it('is only finished after it was tried out, and shows checks and pictures', async () => {
    const p = k.project({})
    k.kit.page = fakePage([])
    k.plays(write('index.html', '<title>T</title><p>Menu</p>'), say('Done.'), begin, call('use_test', { actions: [{ do: 'press', key: 'Down' }, { do: 'picture' }] }), end('met'), say('Open index.html.'))
    const id = start(p.id)
    await k.ended(id)
    expect(k.task(id).state).toBe('done')
    expect(k.told(k.toMain()[2])).toContain('You are not finished yet. The result was not tried out yet.')
    const t = k.brain.panel(id).tryout!
    expect(t).toMatchObject({ state: 'done', command: 'index.html', looked: null, found: [], checks: [{ text: checks[0], result: 'met', proof: 'I saw it.' }, { result: 'met' }] })
    expect(t.pictures).toHaveLength(2)
    expect(k.brain.tryouts.picture(t.pictures[0]!.id)).toMatch(/^data:image\/png;base64,/)
    expect(k.toMain().at(-1).messages.some((m: any) => JSON.stringify(m.content).includes('Nobody can look at the pictures'))).toBe(true)
    await k.brain.removeTask(id)
    expect(() => k.brain.tryouts.picture(t.pictures[0]!.id)).toThrow('no longer exists')
  })

  it('warns when memory is short next to the built-in model, and does not start a test when the device could freeze', async () => {
    const p = k.project({}), before = k.brain.room
    k.kit.page = fakePage([])
    try {
      k.brain.room = async () => ({ stop: false, text: 'Little memory is free.' })
      k.plays(write('index.html', '<p>Menu</p>'), begin, end('met'), say('Done.'))
      const first = start(p.id)
      await k.ended(first)
      expect([k.task(first).state, k.brain.panel(first).tryout!.state, k.notes(first).some((n) => n.includes('Little memory'))]).toEqual(['done', 'done', true])
      k.brain.room = async () => ({ stop: true, text: 'Too little memory is free.' })
      k.plays(write('index.html', '<p>Menu 2</p>'), begin, say('Done.'), say('Not tested, because memory is short.'), say('Not tested, because memory is short.'), say('Not tested, because memory is short.'))
      const second = start(k.project({}).id)
      await k.ended(second)
      expect(k.told(k.toMain().at(-1)!) + JSON.stringify(k.toMain().at(-1)!.messages)).toContain('The test was not started. Too little memory is free.')
      expect(k.brain.panel(second).tryout, 'nothing ran').toBeNull()
    } finally { k.brain.room = before }
  })

  it('goes back to the model when a check is not met, and old results do not count after a change', async () => {
    const p = k.project({})
    k.kit.page = fakePage([])
    k.plays(write('index.html', '<p>x</p>'), begin, end('not_met'), say('Done.'), write('index.html', '<p>Menu</p>'), say('Done.'), begin, end('met'), say('Done.'))
    const id = start(p.id)
    await k.ended(id)
    const told = k.toMain().map((b) => k.told(b))
    expect(told[4]).toMatch(/visual test shows problems[\s\S]*Not met: There is a menu/)
    expect(told[6]).toContain('The files changed since the result was last tried out.')
    expect([k.task(id).state, k.brain.panel(id).tryout!.checks[0]!.result]).toEqual(['done', 'met'])
  })

  it('shows the pictures to a model that can see, and asks the chosen one when the main model cannot', async () => {
    const p = k.project({})
    k.kit.page = fakePage([])
    k.app.db.run("UPDATE models SET images = 'yes' WHERE id = ?", k.helper)
    k.kit.settings.eyes = k.helper
    k.plays(write('index.html', '<p>Menu</p>'), begin, end('met'), say('Done.'))
    let id = start(p.id)
    await k.ended(id)
    const asked = k.fake.seen.filter((s) => s.body?.model === 'helper')
    expect(JSON.stringify(asked[0]!.body.messages)).toMatch(/image_url[\s\S]*There is a menu|There is a menu[\s\S]*image_url/)
    expect(k.brain.panel(id).tryout!.looked).toBe('helper')
    expect(JSON.stringify(k.toMain().filter((b) => b.model !== 'helper'))).not.toContain('image_url')
    await k.brain.accept(id)
    k.fake.seen.length = 0
    k.app.db.run("UPDATE models SET images = 'yes' WHERE id = ?", k.main)
    k.plays(write('index.html', '<p>Menu 2</p>'), begin, end('met'), say('Done.'))
    id = start(p.id)
    await k.ended(id)
    k.app.db.run("UPDATE models SET images = 'unknown' WHERE id IN (?, ?)", k.main, k.helper)
    const after = k.toMain()[2].messages
    expect(after.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'image_url' }, { type: 'text' }] })
    // The beginning of the conversation never changes, so a local server does not read it again.
    expect(JSON.stringify(k.toMain()[3].messages.slice(0, after.length))).toBe(JSON.stringify(after))
  })

  it('is not asked for work that nobody sees', async () => {
    const p = k.project({})
    k.plays(write('notes.md', 'x'), write('lib.py', 'x = 1'), say('Done.'))
    const id = start(p.id)
    await k.ended(id)
    expect([k.toMain().length, k.brain.panel(id).tryout]).toEqual([3, null])
  })
})

describe('files from the internet', () => {
  const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  const web = (pages: Record<string, Partial<Awaited<ReturnType<Get>>>>, asked: string[] = []): Get => async (url) => { asked.push(url); const p = pages[url]; return p ? { status: 200, type: '', to: null, body: Buffer.alloc(0), ...p } : { status: 404, type: '', to: null, body: Buffer.from('no') } }

  it('are asked for once per site, saved in the project, and listed with their licence', async () => {
    const p = k.project({}), T = 'https://upload.wikimedia.org/a/burj.jpg', search = { query: { pages: { 1: { index: 1, title: 'File:Burj.jpg', imageinfo: [{ thumburl: `${T}?utm_source=x`, thumbwidth: 1280, thumbheight: 800, mime: 'image/jpeg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Burj.jpg', extmetadata: { LicenseShortName: { value: 'CC BY 2.0' }, Artist: { value: '<a href="x">Ann | Lee</a>' } } }] } } } }, asked: string[] = []
    k.kit.get = (url, ...r) => url.startsWith('https://commons.wikimedia.org/w/api.php') ? (asked.push(url), Promise.resolve({ status: 200, type: '', to: null, body: Buffer.from(JSON.stringify(search)) })) : web({ [T]: { body: JPG }, 'https://a.example.com/x.jpg': { status: 302, to: 'https://b.example.com/y.jpg' }, 'https://b.example.com/y.jpg': { body: JPG }, 'https://a.example.com/2.jpg': { body: JPG } }, asked)(url, ...r)
    k.plays(call('find_pictures', { words: 'Burj Khalifa' }), call('get_file', { url: T, path: 'images/burj.jpg' }), call('get_file', { url: 'https://a.example.com/x.jpg', path: 'images/x.jpg' }), call('get_file', { url: 'https://a.example.com/2.jpg', path: 'images/2.jpg' }), say('Done.'))
    const id = start(p.id), questions: string[] = []
    while (['running', 'waiting'].includes(k.task(id).state)) { const t = k.tools(id).find((x) => x.ask); if (t && t.ask!.reasons.join() !== questions.at(-1)) { questions.push(t.ask!.reasons.join()); k.brain.reply({ id: t.ask!.id, decision: 'once' }) } await new Promise((r) => setTimeout(r, 20)) }
    expect(questions).toEqual([expect.stringContaining('Wikimedia Commons'), expect.stringContaining('from a.example.com'), expect.stringContaining('leads on to b.example.com')])
    expect(['images/burj.jpg', 'images/x.jpg', 'images/2.jpg'].map(p.has)).toEqual([true, true, true])
    expect(p.read('SOURCES.md')).toContain('| images/burj.jpg | https://commons.wikimedia.org/wiki/File:Burj.jpg | CC BY 2.0 | Ann Lee |')
    expect(k.task(id).changes.map((c) => c.file).sort()).toEqual(['SOURCES.md', 'images/2.jpg', 'images/burj.jpg', 'images/x.jpg'])
    expect(asked[0]).not.toContain('Make it')
    await k.brain.undo({ taskId: id, files: null, force: [] })
    expect(p.has('images/burj.jpg')).toBe(false)
  })

  it('are found by subject when the search is overloaded', async () => {
    const asked: string[] = [], page = { title: 'File:A.jpg', imageinfo: [{ thumburl: 'https://upload.wikimedia.org/a.jpg', mime: 'image/jpeg', descriptionurl: 'x' }] }
    const get: Get = async (url) => { const c = new URL(url).searchParams.get('gcmtitle'); asked.push(c ?? 'search'); return { status: 200, type: '', to: null, body: Buffer.from(JSON.stringify(c === null ? { error: { info: 'too busy' } } : c === 'Category:Dubai Marina' ? { query: { pages: { 1: page } } } : {})) } }
    expect((await findPictures(get, 'Dubai Marina at night', none)).map((f) => f.title)).toEqual(['A'])
    expect(asked).toEqual(['search', 'Category:Dubai Marina at night', 'Category:Dubai Marina at', 'Category:Dubai Marina'])
    await expect(findPictures(get, 'nothing', none)).rejects.toThrow('too busy')
  })

  it('are refused when they are not what they say, or lead to a private place', async () => {
    const yes = async () => true, d = (url: string, pages = {}) => download(web(pages), url, yes, none)
    expect(await Promise.all(['http://a.com/x.png', 'https://192.168.1.1/x.png', 'https://localhost/x', 'https://u:p@a.com/x', 'https://a.com:8443/x', 'nonsense'].map((u) => d(u).then((r) => 'refused' in r)))).toEqual([true, true, true, true, true, true])
    expect(await d('https://a.com/r', { 'https://a.com/r': { status: 301, to: 'http://10.0.0.1/' } })).toMatchObject({ refused: expect.stringContaining('public addresses') })
    expect(await d('https://a.com/none.jpg')).toMatchObject({ refused: expect.stringContaining('Do not guess addresses') })
    expect(refuses('a.jpg', JPG)).toBeNull()
    expect(refuses('a.png', JPG)).toContain('ending .jpg')
    expect(refuses('a.jpg', Buffer.from('<!doctype html>'))).toContain('leads to a web page')
    expect(['a.exe', 'a.js', 'a.ps1', 'a.html', 'a'].map((f) => refuses(f, Buffer.from('x'))?.slice(0, 16))).toEqual(Array(5).fill('Zorqel gets only'))
    expect([refuses('a.svg', Buffer.from('<svg><path/></svg>')), refuses('a.svg', Buffer.from('<svg onload="x()"></svg>')) !== null, refuses('a.svg', Buffer.from('<svg><script>1</script></svg>')) !== null]).toEqual([null, true, true])
    const list = addSource(addSource('', 'a.jpg', 'https://a.com/1'), 'a.jpg', 'https://a.com/2')
    expect([list.match(/\| a\.jpg \|/g)!.length, list.includes('a.com/2')]).toEqual([1, true])
  })
})

it('reads what models write, and judges without good will', () => {
  expect(['ArrowUp', 'up', 'Space', ' ', 'w', 'F5', '7', 'Enter', 'Hyper'].map(keyCode)).toEqual([38, 38, 32, 32, 87, 116, 55, 13, null])
  expect(readActions([{ do: 'press', key: 'Up' }, { do: 'click', x: '10', y: 20 }, { do: 'wait' }])).toEqual([{ do: 'press', key: 'Up', ms: undefined }, { do: 'click', x: 10, y: 20, text: undefined }, { do: 'wait', ms: 500 }])
  expect([readActions('x'), readActions([{ do: 'hack' }])].map((r) => typeof r)).toEqual(['string', 'string'])
  const open = ['a', 'b', 'c'].map((text) => ({ text, result: 'open' as const, proof: '' }))
  expect(judge(open, [{ number: 1, result: 'met', proof: ' ' }, { number: 2, result: 'perfect', proof: 'x' }]).map((c) => c.result)).toEqual(['not_checked', 'not_checked', 'not_checked'])
  expect([lookAt(png(() => [1, 2, 3]))!.colours, lookAt(png((x) => [x, 0, 0]))!.colours, lookAt(Buffer.from('x'))]).toEqual([1, 40, null])
  expect([isVisible('a.html', () => ''), isVisible('g.py', () => 'import pygame\n'), isVisible('g.py', () => 'x = "import pygame"'), isVisible('a.md', () => 'import pygame')]).toEqual([true, true, false, false])
})
