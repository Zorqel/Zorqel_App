import { useEffect, useRef, useState, type ReactNode } from 'react'
import { copy } from './markdown'
import { languageOf, quoted, toSpeak } from './speech'
import { Icon } from './ui'

/** One button of the row, with its name as a tooltip and for screen readers. */
export const Act = ({ icon, name, hint, disabled, on, onClick }: { icon: string; name: string; hint?: string; disabled?: boolean; on?: boolean; onClick: () => void }) => (
  // A click must not clear what the user marked.
  <button type="button" className={`ghost${on ? ' on' : ''}`} aria-label={name} title={hint ?? name} aria-pressed={on} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={onClick}><Icon name={icon} /></button>
)

// ---- reading aloud ----

/** The reply that is read now. Only one at a time, in the whole window. */
let reading: object | null = null
const listeners = new Set<() => void>()
const tell = (now: object | null) => { reading = now; for (const l of listeners) l() }
export function silence(): void { speechSynthesis.cancel(); tell(null) }

function read(key: object, text: string): void {
  silence()
  // Some voices of other programs send the text to a server. Those are never used.
  const voices = speechSynthesis.getVoices().filter((v) => v.localService), lang = languageOf(text), voice = voices.find((v) => v.lang.toLowerCase().startsWith(lang) && v.default) ?? voices.find((v) => v.lang.toLowerCase().startsWith(lang)) ?? voices.find((v) => v.default) ?? voices[0], parts = toSpeak(text)
  if (!voice || !parts.length) return
  tell(key)
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p)
    u.voice = voice
    u.lang = voice.lang
    u.onend = u.onerror = () => { if (reading === key && i === parts.length - 1) tell(null) }
    speechSynthesis.speak(u)
  })
}
function useReading(key: object): boolean {
  const [now, setNow] = useState(reading === key)
  useEffect(() => { const look = () => setNow(reading === key); listeners.add(look); return () => { listeners.delete(look); if (reading === key) silence() } }, [key])
  return now
}
/** Windows lists its voices a moment after the start. */
function useVoices(): boolean {
  const [any, setAny] = useState(() => speechSynthesis.getVoices().some((v) => v.localService))
  useEffect(() => { const look = () => setAny(speechSynthesis.getVoices().some((v) => v.localService)); look(); speechSynthesis.addEventListener('voiceschanged', look); return () => speechSynthesis.removeEventListener('voiceschanged', look) }, [])
  return any
}

/**
 * Text with a row of actions below it, which is only seen while the mouse or the focus is on it. Its place is kept, so nothing moves.
 * `first` and `more`: further actions. `facts`: tokens, speed and time. `always`: what stays visible.
 */
export function Said({ text, children, onQuote, first, more, always, facts = [], off }: { text: string; children: ReactNode; onQuote?: ((text: string) => void) | undefined; first?: ReactNode; more?: ReactNode; always?: ReactNode; facts?: (string | null | undefined)[]; /** Still being written. */ off?: boolean }) {
  const box = useRef<HTMLDivElement>(null), key = useRef({}), [copied, setCopied] = useState(false), now = useReading(key.current), voices = useVoices()
  const marked = () => { const s = getSelection(); return s && !s.isCollapsed && s.anchorNode && s.focusNode && box.current?.contains(s.anchorNode) && box.current.contains(s.focusNode) ? s.toString().trim() : '' }
  return (
    <div className={`said${now ? ' reading' : ''}`} ref={box}>
      {children}
      {!off && <div className="actions">
        {always}
        <span className="more">
          <Act icon={copied ? 'check' : 'copy'} name={copied ? 'Copied' : 'Copy'} onClick={() => void copy(text).then((ok) => { setCopied(ok); setTimeout(() => setCopied(false), 1500) })} />
          {first}
          {onQuote && <Act icon="quote" name="Quote" hint="Quote it in your next message. Mark a part to quote only that." onClick={() => onQuote(quoted(marked() || text))} />}
          {voices && <Act icon={now ? 'stop' : 'speaker'} name={now ? 'Stop reading' : 'Read aloud'} hint={now ? 'Stop reading' : 'Read aloud with a voice of this device'} on={now} onClick={() => (now ? silence() : read(key.current, marked() || text))} />}
          {more}
          <span className="facts">{facts.filter(Boolean).join(' · ')}</span>
        </span>
      </div>}
    </div>
  )
}
