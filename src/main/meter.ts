import type { Speed, Timing } from '../shared/types'

type Kind = 'reasoning' | 'text' | 'call'
const PHASE: Record<Kind, Speed['phase']> = { reasoning: 'thinking', text: 'writing', call: 'preparing' }
const WINDOW = 4000, SHOW = 300

/**
 * Measures how fast a model writes. Servers give exact counts only at the end of a reply, so the live number is an estimate:
 * local servers send about one token per piece, and cloud providers send bigger pieces of about four letters per token.
 */
export class Meter {
  private asked = 0; private first = 0; private last = 0; private pieces = 0; private chars = 0
  private recent: { at: number; tokens: number }[] = []
  private phase: Speed['phase'] = 'reading'; private since = 0; private shown = 0
  private total = { tokens: 0, ms: 0 }
  private thought = 0; private thinkingSince: number | null = null
  private began: number; private paused = 0; private pausedAt: number | null = null

  constructor(private now: () => number = Date.now) { this.began = now() }

  /** A request goes out. Until the first piece arrives, the model reads. */
  start(): Speed {
    this.asked = this.since = this.now()
    this.first = this.last = this.pieces = this.chars = this.shown = 0
    this.recent = []
    this.phase = 'reading'
    return this.live()
  }

  /** The server says how far it has read. */
  read(part: number): Speed | null {
    const at = this.now()
    if (this.phase !== 'reading' || at - this.shown < SHOW) return null
    this.shown = at
    return { ...this.live(), read: part }
  }

  /** Returns what to show, but not more than about three times a second. */
  add(kind: Kind, text: string): Speed | null {
    if (!text) return null
    const at = this.now(), before = this.written, phase = PHASE[kind], changed = phase !== this.phase
    if (!this.first) this.first = at
    this.last = at
    this.pieces++
    this.chars += text.length
    this.recent.push({ at, tokens: this.written - before })
    if (kind === 'reasoning') this.thinkingSince ??= at; else this.endThought(at)
    if (changed) { this.phase = phase; this.since = at }
    if (!changed && at - this.shown < SHOW) return null
    this.shown = at
    return this.live()
  }

  /** The reply is complete. `output` is the provider's own count, when it gives one. */
  finish(output: number | null): void {
    const at = this.now()
    this.endThought(at)
    // Some providers count thinking they never send. Then only the whole time fits the count.
    const unseen = output !== null && output > this.written * 2 + 20
    const ms = this.first ? (unseen ? at - this.asked : this.last - this.first) : 0
    if (ms > 0) { this.total.tokens += output ?? this.written; this.total.ms += ms }
  }

  /** Waiting for the user is not the model's time. */
  pause(): void { this.pausedAt ??= this.now() }
  resume(): void { if (this.pausedAt !== null) { this.paused += this.now() - this.pausedAt; this.pausedAt = null } }

  timing(): Timing {
    const at = this.now()
    this.endThought(at)
    const waited = this.paused + (this.pausedAt === null ? 0 : at - this.pausedAt)
    // A few words say nothing about speed.
    return { ms: Math.max(0, at - this.began - waited), thinkingMs: this.thought, perSecond: this.total.tokens >= 10 && this.total.ms >= 100 ? (this.total.tokens / this.total.ms) * 1000 : null }
  }

  private get written(): number { return Math.max(this.pieces, this.chars / 4) }
  private endThought(at: number): void { if (this.thinkingSince !== null) { this.thought += at - this.thinkingSince; this.thinkingSince = null } }
  private live(): Speed {
    const at = this.now()
    this.recent = this.recent.filter((r) => at - r.at <= WINDOW)
    const [oldest] = this.recent, ms = oldest ? at - oldest.at : 0
    // The first piece only marks where the counting starts.
    return { phase: this.phase, since: this.since, perSecond: ms >= 250 ? (this.recent.slice(1).reduce((n, r) => n + r.tokens, 0) / ms) * 1000 : null }
  }
}
