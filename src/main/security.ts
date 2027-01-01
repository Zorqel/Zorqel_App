import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { app, protocol, type Session, type WebContents } from 'electron'

export const APP_ORIGIN = 'app://zorqel'

export const APP_CSP = [
  "default-src 'none'", "script-src 'self'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
  "connect-src 'self'", 'frame-src preview:', "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", "object-src 'none'"
].join('; ')

/** Previews show untrusted content. Scripts may run, but there is no network, storage, or access to the app. */
export const PREVIEW_CSP = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'img-src data: blob:', 'font-src data:', 'media-src data: blob:',
  "base-uri 'none'", "form-action 'none'", `frame-ancestors ${APP_ORIGIN}`, 'sandbox allow-scripts', "webrtc 'block'"
].join('; ')

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.json': 'application/json'
}

const previews = new Map<string, string>()

export function createPreview(kind: 'html' | 'svg', source: string): string {
  const id = randomUUID()
  previews.set(id, kind === 'svg' ? `<!doctype html><meta charset="utf-8"><style>body{margin:0;display:grid;place-items:center;min-height:100vh}svg{max-width:100%;height:auto}</style>${source}` : source)
  for (const old of [...previews.keys()].slice(0, -20)) previews.delete(old)
  return `preview://${id}/`
}

export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: 'preview', privileges: { standard: true, secure: true } }
  ])
}

export function secureSession(session: Session, rendererDir: string, devUrl: string | undefined): void {
  session.protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    const file = path.normalize(path.join(rendererDir, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)))
    if (url.host !== 'zorqel' || !file.startsWith(rendererDir + path.sep)) return new Response('Not found', { status: 404 })
    try {
      return new Response(new Uint8Array(await readFile(file)), {
        headers: { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'content-security-policy': APP_CSP, 'x-content-type-options': 'nosniff' }
      })
    } catch { return new Response('Not found', { status: 404 }) }
  })
  session.protocol.handle('preview', (request) => {
    const html = previews.get(new URL(request.url).host)
    return html === undefined
      ? new Response('This preview has expired.', { status: 404 })
      : new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PREVIEW_CSP, 'x-content-type-options': 'nosniff', 'x-dns-prefetch-control': 'off' } })
  })
  // The interface never needs the internet. Model traffic uses a different session in the main process.
  const allowed = ['app:', 'preview:', 'data:', 'blob:', 'devtools:']
  session.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url)
    callback({ cancel: !(allowed.includes(url.protocol) || (devUrl !== undefined && url.host === new URL(devUrl).host)) })
  })
  // Only Zorqel's own page may use the microphone, and never a camera. A preview has another address, so it is refused.
  session.setPermissionRequestHandler((_contents, permission, callback, details) => callback(permission === 'clipboard-sanitized-write' || (permission === 'media' && details.isMainFrame && isAppUrl(details.requestingUrl, devUrl) && 'mediaTypes' in details && details.mediaTypes?.join() === 'audio')))
  session.setPermissionCheckHandler((_contents, permission, origin, details) => permission === 'clipboard-sanitized-write' || (permission === 'media' && details.mediaType === 'audio' && isAppUrl(origin, devUrl)))
  session.setDevicePermissionHandler(() => false)
  session.on('will-download', (event) => event.preventDefault())
}

/** Pages that show the user's own website from the sandbox. */
export const siteContents = new WeakSet<WebContents>()
export function isSiteUrl(url: string): boolean {
  try { const { protocol, hostname } = new URL(url); return protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname) } catch { return false }
}

/** Applies to every page in the app, including ones created later by mistake. */
export function lockNavigation(devUrl: string | undefined): void {
  app.on('web-contents-created', (_event, contents: WebContents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.on('will-frame-navigate', (event) => {
      if (siteContents.has(contents)) { if (event.isMainFrame && !isSiteUrl(event.url)) event.preventDefault(); return }
      const allowed = event.isMainFrame ? isAppUrl(event.url, devUrl) : event.url.startsWith('preview://')
      if (!allowed) event.preventDefault()
    })
  })
}

export function isAppUrl(url: string, devUrl: string | undefined): boolean {
  try {
    const parsed = new URL(url)
    return (parsed.protocol === 'app:' && parsed.host === 'zorqel') || (devUrl !== undefined && parsed.origin === new URL(devUrl).origin)
  } catch { return false }
}
