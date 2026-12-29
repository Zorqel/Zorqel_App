import { Duplex } from 'node:stream'

export interface AppWindow { title: string; width: number; height: number; hung: boolean }

/** Talks with zorqel-relay.exe in the sandbox. Frames: type (1 byte), channel (4), length (4), data. */
export class Relay {
  onLog: (text: string) => void = () => {}
  onExit: (code: number) => void = () => {}
  /** The main window of the program, which nobody sees. */
  window: AppWindow | null = null
  onWindow: () => void = () => {}
  private answers = new Map<number, (data: Buffer) => void>()
  private channels = new Map<number, Channel>()
  private rest: Buffer = Buffer.alloc(0)
  private next = 0
  private decoders = [new TextDecoder(), new TextDecoder()]

  constructor(private write: (data: Uint8Array) => void) {}

  private ask(type: 'K' | 'T' | 'C' | 'I', text: string): Promise<Buffer> {
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.answers.delete(id); reject(new Error('The program did not react.')) }, 20_000)
      this.answers.set(id, (d) => { clearTimeout(timer); resolve(d) })
      this.send(type, id, Buffer.from(text))
    })
  }
  private async act(type: 'K' | 'T' | 'C', text: string): Promise<void> { const said = (await this.ask(type, text)).toString(); if (said !== 'ok') throw new Error(said === 'no window' ? 'The program has no window.' : said) }
  key(code: number, ms: number): Promise<void> { return this.act('K', `${code} ${Math.round(ms)}`) }
  type(text: string): Promise<void> { return this.act('T', text) }
  click(x: number, y: number): Promise<void> { return this.act('C', `${Math.round(x)} ${Math.round(y)}`) }
  /** PNG, or null without a window. */
  async picture(limit: number): Promise<Buffer | null> { const d = await this.ask('I', String(limit)); return d.length ? d : null }

  send(type: 'O' | 'D' | 'E' | 'K' | 'T' | 'C' | 'I', id: number, data: Uint8Array): void {
    const head = Buffer.alloc(9)
    head.write(type, 0, 'latin1')
    head.writeInt32BE(id, 1)
    head.writeInt32BE(data.length, 5)
    this.write(Buffer.concat([head, data]))
  }

  /** What comes from the sandbox is not trusted: a frame that makes no sense ends the connection to it. */
  receive(data: Uint8Array): void {
    this.rest = Buffer.concat([this.rest, data])
    for (;;) {
      if (this.rest.length < 9) return
      const type = String.fromCharCode(this.rest[0]!), id = this.rest.readInt32BE(1), size = this.rest.readInt32BE(5)
      if (!'LODEXWIA'.includes(type) || size < 0 || size > 20_000_000) { this.rest = Buffer.alloc(0); this.close(); return }
      if (this.rest.length < 9 + size) return
      const body = this.rest.subarray(9, 9 + size)
      this.rest = this.rest.subarray(9 + size)
      if (type === 'L') this.onLog(this.decoders[id ? 1 : 0]!.decode(body, { stream: true }))
      else if (type === 'X') this.onExit(Number(body.toString('latin1')) || 0)
      else if (type === 'W') { const [w, h, state, title = ''] = body.toString('utf8').split('\t'); this.window = state ? { title: title.slice(0, 200), width: Number(w), height: Number(h), hung: state === 'hung' } : null; this.onWindow() }
      else if (type === 'I' || type === 'A') { this.answers.get(id)?.(Buffer.from(body)); this.answers.delete(id) }
      else if (type === 'O') this.channels.get(id)?.opened()
      else if (type === 'D') this.channels.get(id)?.push(Buffer.from(body))
      else { this.channels.get(id)?.push(null); this.channels.get(id)?.ended(); this.channels.delete(id) }
    }
  }

  /** A connection to a program in the sandbox that listens on this port. */
  open(port: number): Promise<Duplex> {
    const id = ++this.next, channel = new Channel(this, id)
    this.channels.set(id, channel)
    channel.on('close', () => this.channels.delete(id))
    this.send('O', id, Buffer.from(String(port)))
    return channel.ready
  }
  close(): void { for (const a of this.answers.values()) a(Buffer.alloc(0)); this.answers.clear(); for (const c of this.channels.values()) c.destroy(); this.channels.clear() }
}

class Channel extends Duplex {
  readonly ready: Promise<Duplex>
  private settle!: { yes: (d: Duplex) => void; no: (e: Error) => void }
  constructor(private relay: Relay, private id: number) {
    super({ allowHalfOpen: true })
    this.ready = new Promise((yes, no) => { this.settle = { yes, no } })
    this.ready.catch(() => {})
    this.on('close', () => this.ended())
  }
  opened(): void { this.settle.yes(this) }
  ended(): void { this.settle.no(new Error('The program did not answer.')) }
  override _read(): void { /* Data is pushed as it comes. */ }
  override _write(chunk: Buffer, _encoding: string, done: () => void): void { for (let at = 0; at < chunk.length; at += 262_144) this.relay.send('D', this.id, chunk.subarray(at, at + 262_144)); done() }
  override _final(done: () => void): void { this.relay.send('E', this.id, Buffer.alloc(0)); done() }
  // HTTP calls these on every connection.
  setTimeout(): this { return this }
  setNoDelay(): this { return this }
  setKeepAlive(): this { return this }
  ref(): this { return this }
  unref(): this { return this }
}
