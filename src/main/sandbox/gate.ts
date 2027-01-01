import { lookup } from 'node:dns/promises'
import { createServer, type Server } from 'node:http'
import { BlockList, connect, isIP, type AddressInfo, type Socket } from 'node:net'

/** Where the usual package managers get their packages. */
export const PACKAGE_SITES = ['registry.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org', 'api.nuget.org', 'crates.io', 'index.crates.io', 'static.crates.io', 'proxy.golang.org', 'sum.golang.org', 'repo.maven.apache.org', 'rubygems.org', 'repo.packagist.org']

const V4 = [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const
const V6 = [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['2002::', 16]] as const
const PRIVATE = new BlockList()
for (const [net, bits] of V4) PRIVATE.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of V6) PRIVATE.addSubnet(net, bits, 'ipv6')
/** All of them as Windows wants them, without this device itself. */
export const NOT_PUBLIC = [...V4, ...V6].filter(([net]) => net !== '127.0.0.0' && net !== '::').map(([net, bits]) => `${net}/${bits}`)

/** This device, the home network, and everything else that is not on the open internet. */
export function isPrivate(address: string): boolean {
  const kind = isIP(address), mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]
  if (mapped) return isPrivate(mapped)
  return kind === 0 || (kind === 6 && /^::ffff:/i.test(address)) || PRIVATE.check(address, kind === 4 ? 'ipv4' : 'ipv6')
}

export const siteAllowed = (host: string, sites: readonly string[]): boolean => sites.some((s) => host.toLowerCase() === s.toLowerCase())
/** A site as the user sees it in a question. Null when it is no public name. */
export function siteName(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const host = text.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:?#].*$/, '')
  return /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,61}$/.test(host) && !/\.(local|lan|home|internal|intranet|localhost|arpa)$/.test(host) ? host : null
}

/** Connects to a public address only. The name is looked up once, so it cannot change between the check and the call. */
export async function reach(host: string, port: number): Promise<Socket> {
  const found = await lookup(host, { all: true }), address = found.find((a) => !isPrivate(a.address))
  if (!address || found.some((a) => isPrivate(a.address))) throw new Error('This name leads into the home network.')
  return new Promise((resolve, reject) => {
    const s = connect({ host: address.address, port, timeout: 20_000 }, () => { s.setTimeout(0); s.off('error', reject); resolve(s) })
    s.once('error', reject)
    s.once('timeout', () => s.destroy(new Error('No answer.')))
  })
}

/** The only way out of the sandbox while a command may use some sites. It lives as long as the command. */
export class Gate {
  /** Sites that were refused. */
  readonly refused = new Set<string>()
  private server: Server
  private sockets = new Set<Socket>()

  constructor(private sites: readonly string[], private open: typeof reach = reach) {
    this.server = createServer((q, r) => { let host = q.url ?? ''; try { host = new URL(host).hostname } catch { /* Shown as it came. */ } this.refuse(host); r.writeHead(403, { 'content-type': 'text/plain' }).end('Zorqel does not allow this site.') })
    this.server.on('connection', (s) => { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)) })
    this.server.on('connect', (q, client: Socket, head: Buffer) => {
      const [host = '', port] = (q.url ?? '').split(':')
      client.on('error', () => {})
      if (port !== '443' || !siteAllowed(host, this.sites)) { this.refuse(host); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
      this.open(host, 443).then((up) => {
        this.sockets.add(up)
        up.on('error', () => client.destroy())
        up.on('close', () => { this.sockets.delete(up); client.destroy() })
        client.on('close', () => up.destroy())
        client.write('HTTP/1.1 200 OK\r\n\r\n')
        up.write(head)
        up.pipe(client)
        client.pipe(up)
      }, () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'))
    })
  }
  private refuse(host: string): void { if (host && this.refused.size < 20) this.refused.add(host.slice(0, 200)) }

  async start(): Promise<string> {
    await new Promise<void>((resolve, reject) => { this.server.once('error', reject); this.server.listen(0, '127.0.0.1', resolve) })
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }
  close(): void { for (const s of this.sockets) s.destroy(); this.server.close() }
}
