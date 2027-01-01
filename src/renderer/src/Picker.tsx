import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Level } from '../../shared/types'
import { Icon } from './ui'

export interface PickerItem { value: string; label: string; /** A second line. */ about?: string; /** Short words behind the name. */ tags?: string[]; size?: string; level?: Level }
/** What each icon means, for the tooltip, for screen readers and for the line below the menus. */
export const FITS: Record<Level, string> = { well: 'Fits on the graphics card', slow: 'Shares graphics memory and RAM', too_big: 'Does not fit on this device', unsupported: 'Does not run on this device' }

/** Green check, yellow mark or red cross. The shape differs too, for people who do not see the colours. */
export const LevelIcon = ({ level }: { level: Level }) => (
  <svg className={`level ${level}`} viewBox="0 0 20 20" role="img" aria-label={FITS[level]}><title>{FITS[level]}</title><circle cx="10" cy="10" r="9" />
    <path d={level === 'well' ? 'M5.8 10.4l2.8 2.8 5.6-6.2' : level === 'slow' ? 'M10 5.4v5.4M10 14.2v.1' : 'M6.8 6.8l6.4 6.4M13.2 6.8l-6.4 6.4'} /></svg>
)

/** A menu whose entries have a second line, a size and an icon, which the menus of Windows cannot show. */
export function Picker({ label, items, value, disabled, onChoose }: { label: string; items: PickerItem[]; value: string; disabled?: boolean; onChoose: (value: string) => void }) {
  const [open, setOpen] = useState(false), [at, setAt] = useState(0), id = useId(), box = useRef<HTMLDivElement>(null), list = useRef<HTMLUListElement>(null), typed = useRef({ text: '', when: 0 })
  const now = items.find((i) => i.value === value)
  const show = () => { setAt(Math.max(0, items.findIndex((i) => i.value === value))); setOpen(true) }
  const take = (i: number) => { setOpen(false); if (items[i] && items[i].value !== value) onChoose(items[i].value) }
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])
  // It opens at the top, where the entries are that fit best. Only the keyboard moves the list.
  const move = (to: number) => { setAt(to); list.current?.children[to]?.scrollIntoView({ block: 'nearest' }) }
  const key = (e: KeyboardEvent) => {
    if (!open) { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); show() } return }
    const to = { ArrowDown: Math.min(items.length - 1, at + 1), ArrowUp: Math.max(0, at - 1), Home: 0, End: items.length - 1 }[e.key]
    if (to !== undefined) { e.preventDefault(); move(to) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); take(at) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false) }
    else if (e.key === 'Tab') setOpen(false)
    else if (e.key.length === 1) {
      const t = typed.current
      t.text = Date.now() - t.when < 800 ? t.text + e.key.toLowerCase() : e.key.toLowerCase(); t.when = Date.now()
      const hit = items.findIndex((i) => i.label.toLowerCase().startsWith(t.text))
      if (hit >= 0) move(hit)
    }
  }
  const line = (i: PickerItem): ReactNode => <>
    <span className="what"><span className="name"><span>{i.label}</span>{i.tags?.map((t) => <span key={t} className="tag">{t}</span>)}</span>{i.about && <span className="hint">{i.about}</span>}</span>
    {i.size && <span className="size">{i.size}</span>}{i.level && <LevelIcon level={i.level} />}
  </>
  return (
    <div className="picker" ref={box}>
      <span className="label" id={`${id}l`}>{label}</span>
      <button type="button" role="combobox" aria-labelledby={`${id}l`} aria-haspopup="listbox" aria-expanded={open} aria-controls={`${id}m`} aria-activedescendant={open ? `${id}-${at}` : undefined} disabled={disabled} onClick={() => (open ? setOpen(false) : show())} onKeyDown={key}>
        {now ? line({ ...now, about: '' }) : <span className="what">Choose</span>}<span className="arrow"><Icon name="right" /></span>
      </button>
      {open && <ul role="listbox" id={`${id}m`} aria-labelledby={`${id}l`} ref={list}>
        {items.map((i, n) => <li key={i.value} id={`${id}-${n}`} role="option" aria-selected={i.value === value} className={n === at ? 'at' : ''} onPointerMove={() => n !== at && setAt(n)} onClick={() => take(n)}>{line(i)}</li>)}
      </ul>}
    </div>
  )
}
