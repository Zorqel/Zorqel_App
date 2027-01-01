import { existsSync } from 'node:fs'
import path from 'node:path'
import { insideFolder } from '../brain/policy'
import { lookAt } from './pixels'
import { Relay } from './relay'
import { installs, PACKAGE_SITES, type Program, type Sandbox } from './sandbox'
import { SiteProxy } from './site'

/** A browser page nobody sees. The app uses Electron for it. */
export interface HiddenPage {
  /** Loads the address, and throws when nothing answers. */
  open(url: string): Promise<void>
  picture(limit: number): Promise<Buffer>
  key(name: string, ms: number): Promise<void>
  type(text: string): Promise<void>
  /** In parts of a thousand of the page's visible area. */
  click(x: number, y: number): Promise<void>
  /** What is at this place: a button by its name, or null when nothing there reacts by its nature. */
  hit(x: number, y: number): Promise<string | null>
  /** Buttons, links and fields that can be seen now, with their middle, in the same measure as click. */
  spots(): Promise<{ name: string; x: number; y: number }[]>
  /** Clicks what carries this text. False when there is none. */
  clickText(text: string): Promise<boolean>
  scroll(pixels: number): Promise<void>
  /** The visible area, to try narrow screens. */
  resize(width: number, height: number): Promise<void>
  /** The clock of the page stands still until resume. */
  pause(): Promise<void>
  resume(): Promise<void>
  /** Errors and messages since the last time. */
  news(): string[]
  about(): Promise<{ title: string; text: string; broken: string[] }>
  close(): void
}
export type NewPage = (proxy: SiteProxy, port: number) => HiddenPage

export type Action = { do: 'press'; key: string; ms?: number | undefined } | { do: 'click'; x?: number | undefined; y?: number | undefined; text?: string | undefined } | { do: 'type'; text: string } | { do: 'wait'; ms: number } | { do: 'scroll'; y: number } | { do: 'resize'; width: number; height: number } | { do: 'picture' }
export interface Shot { png: Buffer; note: string }
export interface Report { /** What Zorqel saw, for the model. */ text: string; shots: Shot[] }

/** Names of keys, with the numbers Windows uses. */
const KEYS: Record<string, number> = { left: 37, up: 38, right: 39, down: 40, space: 32, enter: 13, return: 13, escape: 27, esc: 27, tab: 9, backspace: 8, delete: 46, shift: 16, control: 17, ctrl: 17, alt: 18, home: 36, end: 35, pageup: 33, pagedown: 34 }
export function keyCode(name: string): number | null {
  const n = name.trim().toLowerCase().replace(/^arrow/, '')
  if (name === ' ') return 32
  if (KEYS[n]) return KEYS[n]
  if (/^f([1-9]|1[0-2])$/.test(n)) return 111 + Number(n.slice(1))
  return /^[a-z0-9]$/.test(n) ? n.toUpperCase().charCodeAt(0) : null
}
const SPOTS = 40, LIMIT = 1024, START_MS = 30_000
export const isPage = (command: string): boolean => /^[^"'|;&<>]+\.html?$/i.test(command.trim())
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** One program or website that is being tried out in the sandbox. Nobody sees or hears it. */
export class Trial {
  /** Problems that Zorqel measured itself. No opinion of a model can change them. */
  readonly found: string[] = []
  private log = ''
  private told = 0
  private ended: { code: number | null } | null = null
  private relay: Relay | null = null
  private program: Program | null = null
  private ports: number[] = []
  private page: HiddenPage | null = null
  private last: { hash: string; moved: boolean; width: number; height: number } | null = null
  private proxy = new SiteProxy()
  private stopping = false
  /** What the clicks of this call met, so a miss is not taken for a broken button. */
  private hits: string[] = []

  private constructor(private sandbox: Sandbox, private newPage: NewPage | null, private project: { id: string; folder: string }, readonly command: string, private online = false) { this.proxy.online = online }

  static async start(sandbox: Sandbox, newPage: NewPage | null, project: { id: string; folder: string }, command: string, signal: AbortSignal, online = false): Promise<{ trial: Trial; report: Report }> {
    const t = new Trial(sandbox, newPage, project, command.trim(), online)
    try { await t.begin(signal); const report = await t.report([await t.shot()]); await t.hold(true); return { trial: t, report } } catch (e) { await t.stop(); throw e }
  }

  get running(): boolean { return !this.stopping && !this.ended }
  get kind(): 'window' | 'page' | 'text' { return this.page ? 'page' : this.relay?.window ? 'window' : 'text' }
  private note(problem: string): void { if (!this.found.includes(problem) && this.found.length < 20) this.found.push(problem) }

  private async begin(signal: AbortSignal): Promise<void> {
    if (isPage(this.command)) {
      const file = path.join(this.project.folder, this.command)
      if (!insideFolder(this.project.folder, file) || !existsSync(file)) throw new Error('This page does not exist in the project folder.')
      this.proxy.use({ open: () => Promise.reject(new Error('There is no program.')), ports: () => [], files: this.project.folder })
      return this.show(`http://localhost/${path.relative(this.project.folder, file).split(path.sep).map(encodeURIComponent).join('/')}`)
    }
    let relay!: Relay
    const add = (text: string) => { this.log = (this.log + text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')).slice(-200_000) }
    this.program = await this.sandbox.start({ project: this.project.id, folder: this.project.folder, command: this.command, ms: 1_200_000, relay: true, ...(this.online ? { online: true } : installs(this.command) ? { sites: PACKAGE_SITES } : {}) },
      (from, data) => { if (from === 'out') relay.receive(data); else add(new TextDecoder().decode(data)) },
      { begin: (write) => { this.relay = relay = new Relay(write); relay.onLog = add }, ports: (p) => { this.ports = p } })
    void this.program.done.then(({ code }) => { this.ended = { code }; relay.close(); if (code && !this.stopping) this.note(`The program ended with exit code ${code}.`) })
    this.proxy.use({ open: (port) => relay.open(port), ports: () => this.ports })
    const until = Date.now() + START_MS
    let port = 0
    while (Date.now() < until && !this.ended && !relay.window) {
      signal.throwIfAborted()
      // A game may open a port as well. Its window counts, so there is a moment for it to appear.
      if (this.ports.length && !port) port = Date.now()
      if (port && Date.now() - port > 1500) break
      await wait(50)
    }
    if (relay.window) await wait(1200)
    else if (this.ports.length && !this.ended) await this.show(`http://localhost:${this.ports[0]}/`)
  }

  private async show(url: string): Promise<void> {
    if (!this.newPage) throw new Error('Websites cannot be tried out here.')
    this.page = this.newPage(this.proxy, await this.proxy.start())
    for (let i = 0; ; i++) { try { await this.page.open(url); break } catch (e) { if (i === 8 || this.ended) throw e; await wait(700) } }
    await wait(1200)
  }

  private async shot(): Promise<Shot | null> {
    const png = this.page ? await this.page.picture(LIMIT) : this.relay?.window && !this.ended ? await this.relay.picture(LIMIT) : null
    if (!png?.length) return null
    const look = lookAt(png), notes: string[] = []
    if (look) {
      if (look.colours === 1) { notes.push(`It has only one colour, so nothing can be seen.${this.page ? '' : ' If the program is made with WPF, it must draw without the graphics card here: RenderOptions.ProcessRenderMode = RenderMode.SoftwareOnly at its start.'}`); this.note('A picture of the program was empty.') }
      if (this.last?.hash === look.hash) notes.push('It is exactly the same as the picture before.')
      this.last = { hash: look.hash, moved: !!this.last && this.last.hash !== look.hash, width: look.width, height: look.height }
    }
    return { png, note: `${look ? `${look.width} x ${look.height}. ` : ''}${notes.join(' ')}`.trim() }
  }

  /** While the model thinks, the program stands still. Otherwise a game is over before the next key. */
  private async hold(on: boolean): Promise<void> {
    if (this.ended || this.stopping) return
    if (this.page) await (on ? this.page.pause() : this.page.resume())
    else if (this.relay?.window) { this.program?.pause(on); await wait(on ? 30 : 60) }
  }

  async act(actions: Action[], signal: AbortSignal): Promise<Report> {
    await this.hold(false)
    try { return await this.perform(actions, signal) } finally { await this.hold(true) }
  }
  private async perform(actions: Action[], signal: AbortSignal): Promise<Report> {
    const shots: (Shot | null)[] = [], problems: string[] = []
    this.hits = []
    for (const a of actions) {
      signal.throwIfAborted()
      if (this.ended) { problems.push('The program is no longer running, so the rest was not done.'); break }
      try {
        if (a.do === 'wait') await wait(Math.min(20_000, Math.max(0, a.ms)))
        else if (a.do === 'picture') { if (shots.length < 4) shots.push(await this.shot()); else problems.push('At most 4 pictures at a time.') }
        else if (this.page) await this.onPage(this.page, a)
        else if (this.relay?.window) await this.onWindow(this.relay, a)
        else problems.push(`"${a.do}" was not done, because there is no window and no website.`)
      } catch (e) { problems.push(`"${a.do}" did not work: ${(e as Error).message}`) }
    }
    return this.report(shots, problems)
  }

  /** The model gives the place as it sees it in the newest picture. */
  private place(a: { x?: number | undefined; y?: number | undefined }): [number, number] {
    if (a.x === undefined || a.y === undefined) throw new Error('Give x and y, or for a website the text to click.')
    if (!this.last) throw new Error('Take a picture first, so the place is known.')
    if (a.x < 0 || a.y < 0 || a.x >= this.last.width || a.y >= this.last.height) throw new Error(`The newest picture is ${this.last.width} x ${this.last.height}, so this place is outside of it.`)
    return [(a.x / this.last.width) * 1000, (a.y / this.last.height) * 1000]
  }
  private async onPage(page: HiddenPage, a: Action): Promise<void> {
    if (a.do === 'press') { if (keyCode(a.key) === null) throw new Error(`The key "${a.key}" is not known.`); return page.key(a.key, Math.min(5000, a.ms ?? 80)) }
    if (a.do === 'type') return page.type(a.text)
    if (a.do === 'scroll') return page.scroll(a.y)
    if (a.do === 'resize') return page.resize(Math.min(2560, Math.max(200, Math.round(a.width))), Math.min(2000, Math.max(200, Math.round(a.height))))
    if (a.do === 'click') {
      if (a.text) { if (!(await page.clickText(a.text))) throw new Error(`Nothing with the text "${a.text}" was found.`); return }
      const at = this.place(a), met = await page.hit(...at).catch(() => null)
      this.hits.push(`The click at ${Math.round(a.x!)}, ${Math.round(a.y!)} met ${met ?? 'no button, link or field'}.`)
      return page.click(...at)
    }
  }
  private async onWindow(relay: Relay, a: Action): Promise<void> {
    if (a.do === 'press') { const code = keyCode(a.key); if (code === null) throw new Error(`The key "${a.key}" is not known.`); return relay.key(code, Math.min(5000, a.ms ?? 80)) }
    if (a.do === 'type') return relay.type(a.text)
    if (a.do === 'scroll' || a.do === 'resize') throw new Error('This works only on websites.')
    if (a.do === 'click') { if (a.x === undefined) throw new Error('In a window, click with x and y from the newest picture.'); return relay.click(...this.place(a)) }
  }

  private async report(shots: (Shot | null)[], problems: string[] = []): Promise<Report> {
    // A program that stood still counts as hung for Windows until it has caught up. Only one that stays like that really is.
    if (!this.page) for (let i = 0; i < 70 && this.relay?.window?.hung && !this.ended; i++) await wait(100)
    const kept = shots.filter((s) => s !== null), lines: string[] = [...problems, ...this.hits], w = this.relay?.window
    if (this.page) {
      const errors = this.page.news(), about = await this.page.about().catch(() => null)
      for (const e of errors) if (/^error/i.test(e)) this.note(`The page reported: ${e.slice(0, 300)}`)
      for (const b of about?.broken ?? []) this.note(`A picture on the page does not load: ${b.slice(0, 200)}`)
      lines.push(`The website is open${about?.title ? `, with the title "${about.title.slice(0, 200)}"` : ''}.`)
      if (errors.length) lines.push(`Messages of the page:\n${errors.slice(0, 20).map((e) => e.slice(0, 500)).join('\n')}`)
      if (about?.broken.length) lines.push(`Pictures that do not load: ${about.broken.slice(0, 10).join(', ')}`)
      if (this.proxy.refused.size) { lines.push(`The page wanted these sites, which are closed in the test: ${[...this.proxy.refused].join(', ')}. Use local files instead. get_file brings them into the project.`); for (const h of this.proxy.refused) this.note(`The page needs ${h}, which was closed in the test.`) }
      const spots = kept.length && this.last ? await this.page.spots().catch(() => []) : []
      // Models are often a little off when they read a place from a picture.
      if (spots.length) lines.push(`Buttons, links and fields in the newest picture, with their middle: ${spots.slice(0, SPOTS).map((s) => `${JSON.stringify(s.name)} ${Math.round((s.x / 1000) * this.last!.width)}, ${Math.round((s.y / 1000) * this.last!.height)}`).join(' · ')}${spots.length > SPOTS ? ` and ${spots.length - SPOTS} more` : ''}`)
      if (about?.text) lines.push(`Text that can be seen on the page:\n${about.text.slice(0, 1500)}`)
    } else if (w && !this.ended) {
      lines.push(`The program shows a window "${w.title}", ${w.width} x ${w.height}.`)
      if (w.hung) { lines.push('The window does not react any more.'); this.note('The window stopped reacting.') }
    } else if (this.ended) lines.push(`The program ended${this.ended.code === null ? '' : ` with exit code ${this.ended.code}`}.`)
    else lines.push('The program runs. It has no window and no website yet.')
    const log = this.log.slice(this.told)
    this.told = this.log.length
    if (/Traceback \(most recent call last\)|Unhandled exception|Uncaught \w*Error|\bpanicked at\b/i.test(log)) this.note(`The output has an error: ${/^(?!Traceback)\S*(Error|Exception|panicked).*$/m.exec(log.slice(log.search(/Traceback|Unhandled|Uncaught|panicked/i)))?.[0].trim().slice(0, 300) ?? 'see the output'}`)
    if (log.trim()) lines.push(`New output:\n${log.trim().slice(-4000)}`)
    kept.forEach((s, i) => lines.push(`Picture ${i + 1}: ${s.note}`))
    if (!this.ended && (this.page || w)) lines.push('It now stands still until your next use_test, so take your time.')
    return { text: lines.join('\n'), shots: kept }
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.page?.close()
    this.page = null
    await this.program?.stop()
    this.relay?.close()
    this.proxy.close()
  }
}
