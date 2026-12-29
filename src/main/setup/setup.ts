import { homedir, userInfo } from 'node:os'
import type { SandboxStatus, SetupItem, SetupState } from '../../shared/types'
import { removeSecrets } from '../brain/redact'
import type { Db } from '../db'
import { MXC, type Sandbox } from '../sandbox/sandbox'
import type { Toolbox } from './toolbox'
import { hasWindowsSandbox, judgeWindows, readWindows, windowsSandboxOn, type WindowsInfo } from './windows'

interface Saved { /** When the user read what Microsoft's sandbox reports. */ notice: number | null; /** What was running at the last good test. */ tested: string | null }
const LATER = 'Read the short notice about the sandbox first. Then Zorqel can test its work.'

/** Finds out whether Zorqel's test room works, in plain words. The user sees it only when something is missing. */
export class Setup {
  private windows: WindowsInfo | null | undefined
  private feature: boolean | null | undefined

  constructor(private db: Db, private sandbox: Sandbox, readonly tools: Toolbox, private version: string, private read: typeof readWindows = readWindows, private readFeature: typeof windowsSandboxOn = windowsSandboxOn) {
    // Microsoft's sandbox reports to Microsoft that it ran. So it does not run at all before the user knows that.
    sandbox.allowed = () => (this.saved.notice ? null : LATER)
  }

  private get saved(): Saved { const r = this.db.get("SELECT value FROM settings WHERE key = 'setup'"); return { notice: null, tested: null, ...(r ? JSON.parse(r.value) : {}) } }
  private save(change: Partial<Saved>): void { this.db.run("INSERT OR REPLACE INTO settings VALUES ('setup', ?)", JSON.stringify({ ...this.saved, ...change })) }

  /** At every start. The real test takes about half a second, so nobody has to rely on what was true last week. */
  async begin(): Promise<void> { if (this.saved.notice) await this.check() }
  async accept(): Promise<SetupState> { this.save({ notice: Date.now() }); return this.check() }

  async check(): Promise<SetupState> {
    this.windows = await this.read()
    this.feature = undefined
    const status = await this.sandbox.check(true), now = this.signature()
    if (status.state === 'ready') this.save({ tested: now })
    return this.state()
  }
  /** Removes what a crash may have left, checks the files again, and tests again. */
  async repair(): Promise<SetupState> { await this.sandbox.stopAll(); this.sandbox.tidy(); return this.check() }

  private signature(): string { return `${this.windows?.build}.${this.windows?.revision}|${this.version}|${MXC}` }

  async state(): Promise<SetupState> {
    this.windows ??= await this.read()
    const status = this.sandbox.status, { notice, tested } = this.saved
    return { notice: !notice, ready: status.state === 'ready', changed: !!tested && tested !== this.signature(), items: this.items(status), tools: this.tools.list() }
  }

  private items(status: SandboxStatus): SetupItem[] {
    const w = judgeWindows(this.windows ?? null), ready = status.state === 'ready', done = status.state !== 'unknown' && status.part !== 'notice'
    // The real test counts more than a version number.
    const windows: SetupItem = ready || w.state === 'ready' || w.state === 'unknown' ? { id: 'windows', name: 'Windows', state: 'ready', text: w.text } : w.state === 'action' ? { id: 'windows', name: 'Windows', state: 'action', text: w.text, fix: { id: 'update', label: 'Open Windows Update', about: 'Opens the settings page of Windows. Windows says there how large the updates are. They usually need a restart, and Windows may ask for administrator rights.' } } : { id: 'windows', name: 'Windows', state: 'unsupported', text: w.text }
    const blocked = windows.state !== 'ready'
    const support: SetupItem = ready || (done && status.part === 'test') ? { id: 'support', name: 'Sandbox of Windows (MXC)', state: 'ready', text: `Available. Zorqel brings version ${MXC}.` }
      : !done ? { id: 'support', name: 'Sandbox of Windows (MXC)', state: 'action', text: 'Not checked yet.' }
      : status.part === 'files' ? { id: 'support', name: 'Sandbox of Windows (MXC)', state: 'action', text: `${status.reason} A security program may have removed it.`, fix: { id: 'repair', label: 'Repair', about: 'Looks at the files again and repeats the test. If a file is really gone, install Zorqel again. Your chats and settings stay.' } }
      : { id: 'support', name: 'Sandbox of Windows (MXC)', state: blocked ? windows.state : 'action', text: blocked ? 'It comes with the Windows version above.' : status.reason, ...(blocked ? {} : { fix: { id: 'update' as const, label: 'Open Windows Update', about: 'Opens the settings page of Windows. Current updates usually bring what is missing. They may need a restart.' } }) }
    const test: SetupItem = ready ? { id: 'test', name: 'Real test', state: 'ready', text: 'A small program ran in the sandbox. It could write in its own folder, and a file outside was closed to it.' }
      : { id: 'test', name: 'Real test', state: blocked ? windows.state : 'action', text: done && status.part === 'test' ? status.reason : 'It runs when the points above are ready.', ...(done && status.part === 'test' ? { fix: { id: 'repair' as const, label: 'Repair', about: 'Removes leftovers of earlier tests and repeats the test. Your projects are not touched.' } } : {}) }
    return [windows, support, { id: 'once', name: 'One-time setup', state: 'ready', text: 'Not needed. This kind of sandbox works without administrator rights, installation or a restart.' }, test, this.optional()]
  }

  private optional(): SetupItem {
    const name = 'Windows Sandbox', about = 'This is another program of Windows. Only the "Clean test" button in Brain uses it, and everything else works without it.'
    if (!this.windows || !hasWindowsSandbox(this.windows.edition)) return { id: 'extra', name, state: 'unsupported', text: `${about} This edition of Windows does not have it.` }
    return { id: 'extra', name, state: 'optional', text: `${about}${this.feature === true ? ' It is turned on.' : this.feature === false ? ' It is turned off.' : ''}` }
  }

  /** For a question to somebody else. No keys, no name of the user, no private folders. */
  async report(): Promise<string> {
    if (this.windows && hasWindowsSandbox(this.windows.edition) && this.feature === undefined) this.feature = await this.readFeature()
    const s = await this.state()
    return cleanReport([`Zorqel ${this.version}, sandbox report of ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, '', ...s.items.map((i) => `${i.name}: ${i.state}. ${i.text}`), `Notice read: ${s.notice ? 'no' : 'yes'}`, `Edition: ${this.windows?.edition ?? 'unknown'}`, '', ...s.tools.map((t) => `${t.name}: ${t.where === 'pc' ? 'installed on this PC' : t.where === 'zorqel' ? `added by Zorqel, ${t.version}` : 'not found'}`)].join('\n'))
  }
}

export function cleanReport(text: string, home = homedir(), user = userInfo().username): string {
  const plain = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return removeSecrets(text).replace(/\b[a-z]:[\\/][^\r\n"'<>|]*/gi, (p) => (p.toLowerCase().startsWith((process.env.SystemRoot ?? 'c:\\windows').toLowerCase()) ? p : '<folder>')).replace(new RegExp(plain(home), 'gi'), '<folder>').replace(new RegExp(`\\b${plain(user)}\\b`, 'gi'), '<user>')
}
