import { request, type RequestOptions } from 'node:https'
import path from 'node:path'
import type { Socket } from 'node:net'
import { reach, siteName } from '../sandbox/gate'

/** Zorqel gets files itself, so the sandbox stays offline. No cookies, no keys, only encrypted and public addresses. */
export type Get = (url: string, limit: number, signal: AbortSignal) => Promise<{ status: number; type: string; to: string | null; body: Buffer }>

export const httpsGet: Get = async (url, limit, signal) => {
  const u = new URL(url), socket: Socket = await reach(u.hostname, 443)
  return new Promise((resolve, reject) => {
    // The address was checked once. The certificate still has to fit the name.
    const q = request({ host: u.hostname, servername: u.hostname, path: u.pathname + u.search, socket, agent: false, signal, timeout: 60_000, headers: { 'user-agent': 'Zorqel/0.2 (desktop app)', accept: '*/*', 'accept-encoding': 'identity' } } as RequestOptions, (r) => {
      const parts: Buffer[] = []
      let size = 0
      r.on('data', (d: Buffer) => { if ((size += d.length) > limit) { q.destroy(new Error(`The file is larger than ${Math.round(limit / 1e6)} MB.`)); return } parts.push(d) })
      r.on('end', () => resolve({ status: r.statusCode ?? 0, type: r.headers['content-type'] ?? '', to: r.headers.location ?? null, body: Buffer.concat(parts) }))
      r.on('error', reject)
    })
    q.on('timeout', () => q.destroy(new Error('The site did not answer in time.')))
    q.on('error', (e) => { socket.destroy(); reject(e) })
    q.end()
  })
}

const at = (b: Buffer, text: string, from = 0) => b.toString('latin1', from, from + text.length) === text
const text = (b: Buffer) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { return null } }
const KINDS: { names: string[]; what: string; fits: (b: Buffer) => boolean }[] = [
  { names: ['png'], what: 'PNG picture', fits: (b) => at(b, '\x89PNG\r\n\x1a\n') },
  { names: ['jpg', 'jpeg'], what: 'JPEG picture', fits: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { names: ['webp'], what: 'WebP picture', fits: (b) => at(b, 'RIFF') && at(b, 'WEBP', 8) },
  { names: ['gif'], what: 'GIF picture', fits: (b) => at(b, 'GIF87a') || at(b, 'GIF89a') },
  { names: ['avif'], what: 'AVIF picture', fits: (b) => at(b, 'ftypavif', 4) || at(b, 'ftypavis', 4) },
  { names: ['ico'], what: 'icon', fits: (b) => b.length > 6 && b.readUInt32LE(0) === 0x10000 },
  // An SVG can carry scripts. Such a file is a program and not a picture.
  { names: ['svg'], what: 'SVG picture', fits: (b) => { const t = text(b); return !!t && /<svg[\s>]/i.test(t.slice(0, 5000)) && !/<script|\son\w+\s*=|javascript:|<foreignObject|<!ENTITY/i.test(t) } },
  { names: ['woff2'], what: 'font', fits: (b) => at(b, 'wOF2') }, { names: ['woff'], what: 'font', fits: (b) => at(b, 'wOFF') },
  { names: ['ttf', 'otf'], what: 'font', fits: (b) => b.length > 4 && (b.readUInt32BE(0) === 0x10000 || at(b, 'OTTO') || at(b, 'true')) },
  { names: ['mp3'], what: 'MP3 sound', fits: (b) => at(b, 'ID3') || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0) }, { names: ['ogg'], what: 'Ogg sound', fits: (b) => at(b, 'OggS') }, { names: ['wav'], what: 'WAV sound', fits: (b) => at(b, 'RIFF') && at(b, 'WAVE', 8) },
  { names: ['mp4'], what: 'MP4 video', fits: (b) => at(b, 'ftyp', 4) && !at(b, 'ftypavi', 4) }, { names: ['webm'], what: 'WebM video', fits: (b) => b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3 },
  { names: ['glb'], what: '3D model', fits: (b) => at(b, 'glTF') },
  { names: ['json'], what: 'JSON data', fits: (b) => { const t = text(b); if (t === null) return false; try { JSON.parse(t); return true } catch { return false } } },
  { names: ['csv', 'txt'], what: 'text', fits: (b) => { const t = text(b); return t !== null && !t.includes('\0') && !/^\s*(<!doctype|<html)/i.test(t) } }
]
const kindOf = (file: string) => KINDS.find((k) => k.names.includes(path.extname(file).slice(1).toLowerCase()))
export const FILE_TYPES = KINDS.flatMap((k) => k.names)

/** Why this file is not accepted, or null when it is what its name says. */
export function refuses(file: string, body: Buffer): string | null {
  const kind = kindOf(file)
  if (!kind) return `Zorqel gets only pictures, fonts, sounds, videos, 3D models and data: ${FILE_TYPES.join(', ')}. For program code, install a package.`
  if (!body.length) return 'The file is empty.'
  if (kind.fits(body)) return null
  const real = KINDS.find((k) => k.names[0] !== 'txt' && k.names[0] !== 'csv' && k.names[0] !== 'mp3' && k.fits(body))
  return real ? `This is a ${real.what} and not a ${kind.what}. Save it with the ending .${real.names[0]}.` : `This is not a valid ${kind.what}. ${/^\s*</.test(body.toString('latin1', 0, 200)) ? 'The address leads to a web page. Use the address of the file itself.' : 'Try another address.'}`
}

/** Follows links from one address to another only as long as `allowed` says yes to the site. */
export async function download(get: Get, url: string, allowed: (host: string) => Promise<boolean>, signal: AbortSignal, limit = 25_000_000): Promise<{ body: Buffer; from: string } | { refused: string }> {
  for (let i = 0; i < 6; i++) {
    let u: URL
    try { u = new URL(url) } catch { return { refused: 'This is not a web address.' } }
    if (u.protocol !== 'https:' || (u.port && u.port !== '443') || u.username || u.password || siteName(u.hostname) !== u.hostname) return { refused: 'Only public addresses that begin with https:// can be used.' }
    if (!(await allowed(u.hostname))) return { refused: `The user did not allow ${u.hostname}.` }
    let r = await get(u.href, limit, signal)
    for (let n = 1; r.status === 429 && n < 4; n++) { await new Promise((x) => setTimeout(x, 2000 * n)); signal.throwIfAborted(); r = await get(u.href, limit, signal) }
    if (r.status >= 300 && r.status < 400 && r.to) { url = new URL(r.to, u).href; continue }
    if (r.status !== 200) return { refused: `${u.hostname} answered with ${r.status}${r.status === 404 ? ', so this file does not exist. Do not guess addresses. For pictures, use find_pictures.' : r.status === 429 ? ', because it got too many requests. Wait a little.' : '.'}` }
    return { body: r.body, from: u.href }
  }
  return { refused: 'The address leads from one page to the next without end.' }
}

export interface FoundPicture { title: string; url: string; width: number; height: number; licence: string; author: string; page: string; about: string }
export const PICTURE_SITES = ['commons.wikimedia.org', 'upload.wikimedia.org', 'thumb.wikimedia.org']
const plain = (html: unknown): string => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim()

const API = 'https://commons.wikimedia.org/w/api.php?', INFO = { action: 'query', format: 'json', prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1280', iiextmetadatafilter: 'LicenseShortName|Artist|ImageDescription' }

/** Freely licensed pictures from Wikimedia Commons. The site gets the words and nothing else. */
export async function findPictures(get: Get, words: string, signal: AbortSignal): Promise<FoundPicture[]> {
  const ask = async (q: Record<string, string>): Promise<any> => {
    const r = await get(API + new URLSearchParams(q), 5_000_000, signal), data = r.status === 200 ? JSON.parse(r.body.toString('utf8')) : { error: { info: `status ${r.status}` } }
    if (data.error) throw new Error(`Wikimedia Commons cannot search now: ${plain(data.error.info).slice(0, 200)}`)
    return data.query ?? {}
  }
  let query: any
  try { query = await ask({ ...INFO, generator: 'search', gsrnamespace: '6', gsrsearch: `${words} filetype:bitmap`, gsrlimit: '12' }) } catch (error) {
    signal.throwIfAborted()
    // The search is often overloaded. The pictures are also sorted by subject, which needs no search: "Dubai Marina at night" becomes "Dubai Marina".
    const list = words.replace(/[^\p{L}\p{N}' -]/gu, ' ').trim().split(/\s+/)
    for (let n = Math.min(5, list.length); n > 0 && !query; n--) {
      const name = list.slice(0, n).join(' '), subject = name[0]!.toUpperCase() + name.slice(1), found = await ask({ ...INFO, generator: 'categorymembers', gcmtitle: `Category:${subject}`, gcmtype: 'file', gcmlimit: '30' })
      if (found.pages) query = found
    }
    if (!query) throw error
  }
  const pages = Object.values(query.pages ?? {}) as any[]
  return pages.sort((x, y) => (x.index ?? 0) - (y.index ?? 0)).flatMap((p): FoundPicture[] => {
    const f = p.imageinfo?.[0], m = f?.extmetadata ?? {}
    if (!f?.thumburl || !/^image\/(jpeg|png|webp)$/.test(f.mime)) return []
    const link = new URL(f.thumburl)
    link.search = ''
    return [{ title: plain(p.title).replace(/^File:|\.\w+$/g, ''), url: link.href, width: f.thumbwidth, height: f.thumbheight, licence: plain(m.LicenseShortName?.value) || 'unknown', author: plain(m.Artist?.value).slice(0, 120) || 'unknown', page: f.descriptionurl, about: plain(m.ImageDescription?.value).slice(0, 200) }]
  }).slice(0, 10)
}

export const SOURCES = 'SOURCES.md'
/** The list of files that came from the internet, for the licences. */
export function addSource(old: string, file: string, from: string, known?: FoundPicture): string {
  const head = '# Files from the internet\n\nCheck the licence before you publish the project. Many licences ask you to name the author.\n\n| File | Source | Licence | Author |\n|---|---|---|---|\n', cell = (s: string) => s.replace(/[|\s]+/g, ' ').trim()
  const lines = (old.trim() ? old.trimEnd() : head.trimEnd()).split('\n').filter((l) => !l.startsWith(`| ${cell(file)} |`))
  return `${[...lines, `| ${cell(file)} | ${cell(known?.page ?? from)} | ${cell(known?.licence ?? 'not known')} | ${cell(known?.author ?? 'not known')} |`].join('\n')}\n`
}
