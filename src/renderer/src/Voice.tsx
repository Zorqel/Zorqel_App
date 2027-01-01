import { useEffect, useRef, useState, type RefObject } from 'react'
import type { VoiceSize, VoiceState } from '../../shared/types'
import { call, formatSize } from './api'
import { Dialog, ErrorText, Icon, useAction } from './ui'

const LONGEST = 300, NAMES: Record<VoiceSize, [string, string]> = { small: ['More exact', 'Recommended. Takes about 1 GB of memory while it listens.'], base: ['Smaller', 'Faster, and takes about half the memory. Makes more mistakes.'] }

function useVoice(): VoiceState | null {
  const [state, setState] = useState<VoiceState | null>(null)
  useEffect(() => { void call('voice.get').then(setState, () => {}); return window.zorqel.onEvent((e) => { if (e.type === 'voice') setState(e.state) }) }, [])
  return state
}

/** 16-bit sound with one channel and 16,000 values per second, as the speech engine wants it. */
async function toSound(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  const context = new AudioContext()
  try {
    const heard = await context.decodeAudioData(await blob.arrayBuffer()), out = new OfflineAudioContext(1, Math.max(1, Math.ceil(heard.duration * 16_000)), 16_000), source = out.createBufferSource()
    source.buffer = heard
    source.connect(out.destination)
    source.start()
    const samples = (await out.startRendering()).getChannelData(0)
    return new Uint8Array(Int16Array.from(samples.subarray(0, LONGEST * 16_000), (x) => Math.round(Math.max(-1, Math.min(1, x)) * 32767)).buffer)
  } finally { void context.close() }
}

/** Puts text where the cursor is, with a space where one is missing. */
export function insertAt(box: RefObject<HTMLTextAreaElement | null>, text: string, set: (change: (old: string) => string) => void): void {
  const from = box.current?.selectionStart ?? Infinity, to = box.current?.selectionEnd ?? Infinity
  set((old) => { const before = old.slice(0, from), after = old.slice(to); return `${before}${before && !/\s$/.test(before) ? ' ' : ''}${text}${after && !/^\s/.test(after) ? ' ' : ''}${after}` })
  setTimeout(() => box.current?.focus())
}

/** Click to speak, click again to stop. The words then stand in the message box, and nothing is sent by itself. */
export function VoiceButton({ onText, onError, disabled }: { onText: (text: string) => void; onError: (text: string | null) => void; disabled: boolean }) {
  const voice = useVoice()
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'reading'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [setting, setSetting] = useState(false)
  const live = useRef<{ recorder: MediaRecorder; keep: boolean } | null>(null), gone = useRef(false)
  const stop = (keep: boolean) => { const l = live.current; if (l && l.recorder.state !== 'inactive') { l.keep = keep; l.recorder.stop() } }
  useEffect(() => { gone.current = false; return () => { gone.current = true; stop(false) } }, [])
  useEffect(() => {
    if (phase !== 'recording') return
    const began = Date.now(), timer = setInterval(() => { const s = Math.floor((Date.now() - began) / 1000); setSeconds(s); if (s >= LONGEST) stop(true) }, 250)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); stop(false) } }
    window.addEventListener('keydown', key)
    return () => { clearInterval(timer); window.removeEventListener('keydown', key) }
  }, [phase])

  const start = async () => {
    onError(null)
    setPhase('starting')
    let stream: MediaStream
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }) } catch (e) {
      setPhase('idle')
      const name = (e as Error).name
      onError(name === 'NotFoundError' ? 'No microphone was found.' : name === 'NotAllowedError' ? 'Windows does not let Zorqel use the microphone. Open the Windows settings, Privacy & security, Microphone, and allow it for desktop apps.' : `The microphone could not be used. ${(e as Error).message}`)
      return
    }
    const off = () => { for (const t of stream.getTracks()) t.stop() }
    if (gone.current) { off(); return }
    const recorder = new MediaRecorder(stream), parts: Blob[] = [], mine = { recorder, keep: false }
    live.current = mine
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data) }
    recorder.onstop = () => void (async () => {
      off()
      live.current = null
      if (!mine.keep || gone.current) { setPhase('idle'); return }
      setPhase('reading')
      try { const text = await call('voice.hear', await toSound(new Blob(parts, { type: recorder.mimeType }))); if (!gone.current) onText(text) } catch (e) { onError((e as Error).message) } finally { setPhase('idle') }
    })()
    setSeconds(0)
    recorder.start()
    setPhase('recording')
  }
  const on = phase === 'recording', time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return <>
    <button type="button" className={`ghost voice${on ? ' on' : ''}`} aria-label={on ? 'Stop speaking' : 'Speak'} aria-pressed={on} title={on ? 'Stop, and write what you said. Esc throws it away.' : 'Speak instead of typing'} disabled={disabled || !voice || phase === 'starting' || phase === 'reading'}
      onClick={() => { if (on) stop(true); else if (!voice?.installed) setSetting(true); else void start() }}><Icon name={on ? 'stop' : 'mic'} />{on && <span>{time}</span>}</button>
    {phase === 'reading' && <span className="hint" role="status">Writing down what you said…</span>}
    {setting && voice && <Dialog title="Voice input" onClose={() => setSetting(false)}><VoiceSetup voice={voice} /><footer><button type="button" className={voice.installed ? 'primary' : ''} onClick={() => setSetting(false)}>{voice.installed ? 'Done' : 'Close'}</button></footer></Dialog>}
  </>
}

/** Also in Settings, General. */
export function VoiceSetup({ voice }: { voice: VoiceState }) {
  const [size, setSize] = useState<VoiceSize>(voice.installed ?? 'small')
  const { busy, error, run } = useAction()
  const { getting } = voice, total = getting ? voice.sizes[getting] : 0
  return <div className="voice-setup">
    <p>Speak in Chat and Brain instead of typing. Zorqel finds out which language you speak. English and French were tried, and the model knows many more. Your voice stays on this device: nothing is sent, and no recording is kept.</p>
    {getting ? <div className="progress" role="status"><p>Downloading the model for speech</p><progress aria-label="Downloading the model for speech" value={voice.done / total} /><p className="hint">{formatSize(voice.done)} of {formatSize(total)}</p><button type="button" onClick={() => void run(() => call('voice.stop'))}>Stop</button></div> : <>
      <fieldset className="voice-sizes"><legend>Model for speech</legend>{(['small', 'base'] as const).map((s) => <label key={s}><input type="radio" name="voice" checked={size === s} onChange={() => setSize(s)} /> <span><strong>{NAMES[s][0]}</strong>, {formatSize(voice.sizes[s])}{voice.installed === s && ' (ready)'}<span className="hint">{NAMES[s][1]}</span></span></label>)}</fieldset>
      <p className="hint">Whisper, made by OpenAI. Licence: MIT. It is downloaded once from Hugging Face, which sees your internet address. After that it works without internet.</p>
      <ErrorText text={error ?? (voice.error || null)} />
      <div className="row">{size !== voice.installed && <button type="button" className="primary" disabled={busy} onClick={() => void run(() => call('voice.install', size))}>Download</button>}{voice.installed && <button type="button" className="danger" disabled={busy} onClick={() => void run(() => call('voice.remove'))}>Delete the model</button>}</div>
      {voice.installed && <p role="status">Voice input is ready. Press the microphone next to the message box.</p>}
    </>}
  </div>
}
export function VoiceSettings() { const voice = useVoice(); return voice && <><h3>Voice input</h3><VoiceSetup key={voice.installed ?? 'none'} voice={voice} /></> }
