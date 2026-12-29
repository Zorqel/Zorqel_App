/**
 * Runs in a tested page before its own scripts. It gives the page a clock that Zorqel can stop.
 * A model needs seconds to look at a picture. Without this a game goes on meanwhile, and the snake is dead before the next key.
 */
export const CLOCK = `(() => {
  const now0 = performance.now.bind(performance), D = Date, set = setTimeout.bind(window), clear = clearTimeout.bind(window), frame = requestAnimationFrame.bind(window), born = D.now() - now0()
  let off = 0, held = null, next = 1e6, asked = false
  const now = () => (held ?? now0()) - off, timers = new Map(), frames = new Map()
  const arm = (t) => { if (held === null) t.real = set(() => fire(t), Math.max(0, t.due - now())) }
  const fire = (t) => { if (held !== null || !timers.has(t.id)) return; if (now() < t.due - 1) return arm(t); if (t.every === null) timers.delete(t.id); else { t.due = Math.max(now(), t.due + t.every); arm(t) } typeof t.fn === 'function' ? t.fn.apply(window, t.args) : (0, eval)(String(t.fn)) }
  const add = (fn, ms, args, every) => { const wait = Math.max(0, Number(ms) || 0), t = { id: ++next, fn, args, due: now() + wait, every: every ? Math.max(4, wait) : null }; timers.set(t.id, t); arm(t); return t.id }
  const drop = (id) => { const t = timers.get(id); if (t) { clear(t.real); timers.delete(id) } else clear(id) }
  window.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false)
  window.setInterval = (fn, ms, ...args) => add(fn, ms, args, true)
  window.clearTimeout = window.clearInterval = drop
  const tick = () => { asked = false; if (held !== null) return; const list = [...frames.values()]; frames.clear(); const at = now(); for (const f of list) try { f(at) } catch (e) { set(() => { throw e }, 0) } }
  const want = () => { if (!asked && frames.size && held === null) { asked = true; frame(tick) } }
  window.requestAnimationFrame = (fn) => { const id = ++next; frames.set(id, fn); want(); return id }
  window.cancelAnimationFrame = (id) => { frames.delete(id) }
  performance.now = now
  const T = function (...a) { return new.target ? Reflect.construct(D, a.length ? a : [born + now()], new.target) : new D(born + now()).toString() }
  T.prototype = D.prototype; T.now = () => Math.floor(born + now()); T.parse = D.parse; T.UTC = D.UTC; D.prototype.constructor = T
  window.Date = T
  let moving = []
  Object.defineProperty(window, '__zorqelClock', { value: Object.freeze({
    stop() { if (held !== null) return; held = now0(); for (const t of timers.values()) clear(t.real); try { moving = document.getAnimations().filter((a) => a.playState === 'running'); for (const a of moving) a.pause() } catch {} },
    go() { if (held === null) return; off += now0() - held; held = null; for (const t of timers.values()) arm(t); want(); for (const a of moving) try { a.play() } catch {} moving = [] }
  }) })
})()`
