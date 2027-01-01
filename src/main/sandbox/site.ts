import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { insideFolder, isSecretFile } from '../brain/policy'
import { reach, siteAllowed, siteName } from './gate'

const HOME = ['localhost', '127.0.0.1', '[::1]', '::1']
const TYPES: Record<string, string> = { '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.txt': 'text/plain', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json' }

export interface Source { /** Connects to a port in the sandbox. */ open(port: number): Promise<Duplex>; ports(): number[]; /** For a website that is only files. */ files?: string }

/**
 * The only connection of the preview. The page sees normal addresses such as http://localhost:5173, and this leads them into the sandbox.
 * It asks for a password, so no other program on this device can use it. Every other site is refused until the user allows it for this run.
 */
export class SiteProxy {
  readonly user = 'zorqel'
  readonly password = randomBytes(24).toString('hex')
  readonly refused = new Set<string>()
  onRefused: () => void = () => {}
  source: Source | null = null
  private allowed: string[] = []
  /** The user turned the internet on. The home network stays closed, because reach() refuses it. */
  online = false
  private sockets = new Set<Duplex>()
  private server: Server

  constructor(private out: typeof reach = reach) {
    this.server = createServer((q, r) => void this.page(q, r).catch(() => { if (!r.headersSent) r.writeHead(502, { 'content-type': 'text/plain' }); r.end('The program did not answer. Is it still starting?') }))
    this.server.on('connection', (s) => this.keep(s))
    this.server.on('connect', (q, s: Socket, head: Buffer) => void this.tunnel(q, s, head).catch(() => s.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')))
  }
  private keep(s: Duplex): void { this.sockets.add(s); s.on('error', () => {}); s.on('close', () => this.sockets.delete(s)) }

  async start(): Promise<number> {
    if (!this.server.listening) await new Promise<void>((resolve, reject) => { this.server.once('error', reject); this.server.listen(0, '127.0.0.1', resolve) })
    return (this.server.address() as AddressInfo).port
  }
  /** A new program: nothing from the last one stays. */
  use(source: Source | null): void { this.source = source; this.allowed = []; this.refused.clear(); this.server.closeIdleConnections() }
  allow(host: string): void { const name = siteName(host); if (!name) throw new Error('This is not a public web site.'); this.allowed.push(name); this.refused.delete(name); this.onRefused() }
  close(): void { for (const s of this.sockets) s.destroy(); this.server.close() }

  private known(q: IncomingMessage): boolean {
    const given = Buffer.from(q.headers['proxy-authorization'] ?? ''), wanted = Buffer.from(`Basic ${Buffer.from(`${this.user}:${this.password}`).toString('base64')}`)
    return given.length === wanted.length && timingSafeEqual(given, wanted)
  }
  private refuse(host: string): void { if (siteName(host) && this.refused.size < 30) { this.refused.add(host); this.onRefused() } }

  private async page(q: IncomingMessage, r: ServerResponse): Promise<void> {
    if (!this.known(q)) { r.writeHead(407, { 'proxy-authenticate': 'Basic realm="Zorqel"' }).end(); return }
    let url: URL
    try { url = new URL(q.url ?? '') } catch { r.writeHead(400).end(); return }
    if (this.online && url.protocol === 'http:' && siteName(url.hostname)) return this.pass(q, r, url, await this.out(url.hostname, Number(url.port || 80)))
    if (url.protocol !== 'http:' || !HOME.includes(url.hostname)) { this.refuse(url.hostname); r.writeHead(403, { 'content-type': 'text/plain' }).end('Zorqel does not allow this site in the preview.'); return }
    if (this.source?.files) return this.file(this.source.files, url, r)
    const port = Number(url.port || 80)
    if (!this.source?.ports().includes(port)) { r.writeHead(502, { 'content-type': 'text/plain' }).end('No program in the sandbox answers at this address.'); return }
    this.pass(q, r, url, await this.source.open(port))
  }
  private pass(q: IncomingMessage, r: ServerResponse, url: URL, socket: Duplex): void {
    const { 'proxy-authorization': _a, 'proxy-connection': _c, ...headers } = q.headers
    const up = request({ createConnection: () => socket, method: q.method, path: url.pathname + url.search, headers: { ...headers, connection: 'close' } }, (answer) => { r.writeHead(answer.statusCode ?? 502, answer.headers); answer.pipe(r) })
    up.on('error', () => { if (!r.headersSent) r.writeHead(502); r.end(); socket.destroy() })
    r.on('close', () => { up.destroy(); socket.destroy() })
    q.pipe(up)
  }

  /** Encrypted sites and web sockets. */
  private async tunnel(q: IncomingMessage, s: Socket, head: Buffer): Promise<void> {
    if (!this.known(q)) { s.end('HTTP/1.1 407 Proxy Authentication Required\r\nproxy-authenticate: Basic realm="Zorqel"\r\ncontent-length: 0\r\n\r\n'); return }
    const [, host = '', port = ''] = /^(.*):(\d+)$/.exec(q.url ?? '') ?? []
    let up: Duplex
    if (HOME.includes(host)) { if (!this.source?.ports().includes(Number(port))) throw new Error('Closed.'); up = await this.source.open(Number(port)) }
    else if ((port === '443' && siteAllowed(host, this.allowed)) || (this.online && siteName(host))) up = await this.out(host, Number(port))
    else { this.refuse(host); s.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
    this.keep(up)
    up.on('close', () => s.destroy())
    s.on('close', () => up.destroy())
    s.write('HTTP/1.1 200 OK\r\n\r\n')
    if (head.length) up.write(head)
    up.pipe(s)
    s.pipe(up)
  }

  private file(folder: string, url: URL, r: ServerResponse): void {
    let file = path.join(folder, decodeURIComponent(url.pathname))
    if (statSync(file, { throwIfNoEntry: false })?.isDirectory()) file = path.join(file, 'index.html')
    if (!insideFolder(folder, file) || isSecretFile(file) || /[\\/]\.git([\\/]|$)/i.test(file) || !existsSync(file) || !statSync(file).isFile()) { r.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return }
    const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
    r.writeHead(200, { 'content-type': /^(text|application\/(json|xml|manifest))/.test(type) ? `${type}; charset=utf-8` : type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(readFileSync(file))
  }
}
