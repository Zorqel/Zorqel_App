import { app, BrowserWindow, session, utilityProcess, type WebContents } from 'electron'
import { CLOCK } from './sandbox/clock'
import { helperEnv } from './sandbox/launch'
import type { Helper } from './sandbox/sandbox'
import type { SiteProxy } from './sandbox/site'
import { keyCode, type HiddenPage } from './sandbox/trial'
import { isSiteUrl, siteContents } from './security'

/** The sandbox helper as a process of its own. It has no window and gets no settings or keys. */
export function electronHelper(file: string): Helper {
  const child = utilityProcess.fork(file, [], { serviceName: 'Zorqel sandbox', stdio: 'ignore', env: helperEnv() })
  let alive = true
  child.on('exit', () => { alive = false })
  return { send: (m) => { if (alive) child.postMessage(m) }, onMessage: (l) => void child.on('message', l), onExit: (l) => void child.on('exit', l), kill: () => void child.kill() }
}

/** Runs in the page: what reacts to a click by its nature, and what a person would call it. */
const FIND = `const REACTS = 'button,a[href],input,select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=checkbox],[role=menuitem],[onclick],[tabindex="0"]', called = (e) => (e.getAttribute('aria-label') || e.innerText || e.placeholder || e.value || e.title || '').replace(/\\s+/g, ' ').trim().slice(0, 60), kind = (e) => ({ A: 'the link', INPUT: 'the field', SELECT: 'the field', TEXTAREA: 'the field' })[e.tagName] || 'the button'`
const START = { width: 1280, height: 800 }, WORLD = 999, NAMES: Record<number, string> = { 37: 'Left', 38: 'Up', 39: 'Right', 40: 'Down', 32: 'Space', 13: 'Return', 27: 'Escape', 9: 'Tab', 8: 'Backspace', 46: 'Delete', 16: 'Shift', 17: 'Control', 18: 'Alt', 36: 'Home', 35: 'End', 33: 'PageUp', 34: 'PageDown' }
const proxies = new WeakMap<WebContents, SiteProxy>()
let count = 0

/** Must run once at the start. Only hidden pages get the password of their own way into the sandbox. */
export function answerProxyLogins(): void {
  app.on('login', (event, contents, _details, auth, reply) => {
    const proxy = contents && proxies.get(contents)
    if (!auth.isProxy || !proxy) return
    event.preventDefault()
    reply(proxy.user, proxy.password)
  })
}

/** Shows a website to nobody: no window, no sound, no access to Zorqel, and only the way into the sandbox as a network. */
export function hiddenPage(proxy: SiteProxy, port: number): HiddenPage {
  // Without "persist:" nothing the page stores is kept, and each test starts empty.
  const s = session.fromPartition(`zorqel-test-${++count}`), news: string[] = []
  s.setPermissionRequestHandler((_c, permission, reply) => reply(permission === 'fullscreen' || permission === 'pointerLock'))
  s.setPermissionCheckHandler((_c, permission) => permission === 'fullscreen' || permission === 'pointerLock')
  s.setDevicePermissionHandler(() => false)
  s.on('will-download', (event) => event.preventDefault())
  s.webRequest.onBeforeRequest((d, reply) => reply({ cancel: !/^(https?|wss?|data|blob):/i.test(d.url) }))
  let size = START
  const window = new BrowserWindow({ ...START, useContentSize: true, show: false, skipTaskbar: true, focusable: false, webPreferences: { session: s, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: false, backgroundThrottling: false } })
  const c = window.webContents, say = (t: string) => { if (news.length < 200) news.push(t) }
  siteContents.add(c)
  proxies.set(c, proxy)
  c.setAudioMuted(true)
  c.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  c.on('console-message', (e) => { if (e.level !== 'debug' && !/^Electron Security Warning|Electron Security Warning/.test(e.message)) say(`${e.level}: ${e.message}`) })
  c.on('render-process-gone', (_e, d) => say(`error: The page crashed (${d.reason}).`))
  c.on('unresponsive', () => say('error: The page does not react.'))
  /** Stops or starts the page's own clock. */
  const clock = (how: 'stop' | 'go') => Promise.race([c.executeJavaScript(`window.__zorqelClock?.${how}()`), new Promise((r) => setTimeout(r, 2000))]).then(() => {}, () => {})
  // A page that asks whether it may be left would wait for an answer forever.
  c.on('will-prevent-unload', (e) => e.preventDefault())
  const run = <T>(code: string): Promise<T> => Promise.race([c.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]) as Promise<T>, new Promise<T>((_r, no) => setTimeout(() => no(new Error('The page does not react.')), 5000))])
  const tap = async (x: number, y: number) => { const at = { x: Math.round(x), y: Math.round(y) }; c.sendInputEvent({ type: 'mouseMove', ...at }); c.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...at }); await new Promise((r) => setTimeout(r, 60)); c.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...at }); await new Promise((r) => setTimeout(r, 150)) }
  return {
    async open(url) {
      if (!isSiteUrl(url)) throw new Error('This is not a website of the test.')
      await s.setProxy({ mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' })
      if (!c.debugger.isAttached()) {
        // Commands are only answered when there is a page.
        await c.loadURL('about:blank')
        c.debugger.attach('1.3')
        for (const [name, input] of [['Page.enable', {}], ['Page.addScriptToEvaluateOnNewDocument', { source: CLOCK }]] as const) await Promise.race([c.debugger.sendCommand(name, input), new Promise((_r, no) => setTimeout(() => no(new Error('The hidden browser did not answer.')), 8000))])
      }
      let status = 200
      c.once('did-navigate', (_e, _u, code) => { status = code })
      await Promise.race([c.loadURL(url), new Promise((_r, no) => setTimeout(() => no(new Error('The website did not load in time.')), 25_000))])
      if (status === 502) throw new Error('The program did not answer.')
      c.focus()
    },
    async picture(limit) { const p = await c.capturePage(), { width, height } = p.getSize(), f = Math.min(1, limit / Math.max(width, height)); return (f < 1 ? p.resize({ width: Math.round(width * f), quality: 'best' }) : p).toPNG() },
    async key(name, ms) {
      const code = keyCode(name)!, key = NAMES[code] ?? (code >= 112 ? `F${code - 111}` : String.fromCharCode(code))
      c.sendInputEvent({ type: 'keyDown', keyCode: key })
      if (code === 32 || code === 13 || key.length === 1) c.sendInputEvent({ type: 'char', keyCode: code === 32 ? ' ' : code === 13 ? '\r' : key.toLowerCase() })
      await new Promise((r) => setTimeout(r, Math.max(20, ms)))
      c.sendInputEvent({ type: 'keyUp', keyCode: key })
    },
    async type(text) { await c.insertText(text) },
    click: (x, y) => tap((x / 1000) * size.width, (y / 1000) * size.height),
    hit: (x, y) => run<string | null>(`(() => { ${FIND}; const e = document.elementFromPoint(${(x / 1000) * size.width}, ${(y / 1000) * size.height})?.closest(REACTS); return e ? kind(e) + ' ' + JSON.stringify(called(e)) : null })()`),
    spots: () => run(`(() => { ${FIND}; return [...document.querySelectorAll(REACTS)].map((e) => { const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, top = r.width > 1 && r.height > 1 && document.elementFromPoint(x, y); return top && (e.contains(top) || top.contains(e)) ? { name: called(e), x: (x / ${size.width}) * 1000, y: (y / ${size.height}) * 1000 } : null }).filter(Boolean).slice(0, 200) })()`),
    async clickText(text) {
      const at = await run<{ x: number; y: number } | null>(`(() => { const want = ${JSON.stringify(text.trim().toLowerCase())}, name = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || e.placeholder || e.title || '').trim().toLowerCase(), seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden' }
        const all = [...document.querySelectorAll('button,a,input,select,textarea,label,[role],[onclick]'), ...document.querySelectorAll('body *')].filter(seen), e = all.find((x) => name(x) === want) || all.filter((x) => name(x).includes(want)).sort((a, b) => name(a).length - name(b).length)[0]
        if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
      if (!at) return false
      await tap(at.x, at.y)
      return true
    },
    async scroll(pixels) { await run(`window.scrollBy({ top: ${Math.round(pixels)}, behavior: 'instant' })`); await new Promise((r) => setTimeout(r, 300)) },
    async resize(width, height) { size = { width, height }; window.setContentSize(width, height); await new Promise((r) => setTimeout(r, 400)) },
    pause: () => clock('stop'), resume: () => clock('go'),
    news: () => news.splice(0),
    about: () => run(`({ title: document.title, text: (document.body?.innerText || '').replace(/\\n{2,}/g, '\\n').slice(0, 3000), broken: [...document.images].filter((i) => i.complete && !i.naturalWidth && i.currentSrc + i.src).map((i) => i.currentSrc || i.src).slice(0, 20) })`),
    close() { if (!window.isDestroyed()) window.destroy() }
  }
}
