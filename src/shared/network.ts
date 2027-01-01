/** True for this device only. */
export const isThisPc = (baseUrl: string): boolean => { try { return /^(127\.\d+\.\d+\.\d+|\[::1\]|localhost|.+\.localhost)$/i.test(new URL(baseUrl).hostname) } catch { return false } }
/** Messages and the key could be read on the way. */
export const isExposed = (c: { baseUrl: string; vpn: boolean }): boolean => /^http:/i.test(c.baseUrl) && !isThisPc(c.baseUrl) && !c.vpn

/** True for this device and private networks. */
export function isLocalAddress(baseUrl: string): boolean {
  let host: string
  try { host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '') } catch { return false }
  // The URL parser has already turned every way to write an IPv4 address into four numbers.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split('.').map(Number) as [number, number]
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
  }
  if (host.includes(':')) return host === '::1' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host)
  return host === 'localhost' || !host.includes('.') || /\.(localhost|local|lan|home\.arpa)$/.test(host)
}
