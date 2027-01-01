import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import type { AttachmentInfo } from '../../shared/types'
import { call, formatSize } from './api'
import { readFile } from './files'
import { Icon } from './ui'

/** Files for the next message, in Chat and in Brain. They come from the button, by dropping them or from the clipboard. */
export function useAttachments(run: (work: () => Promise<void>) => Promise<void>, refuse: (file: { kind: string }) => string | null, off: boolean) {
  const [files, setFiles] = useState<AttachmentInfo[]>([])
  const [dragging, setDragging] = useState(false)
  const add = (list: Iterable<File>) => void run(async () => {
    const problems: string[] = []
    for (const file of list) {
      try {
        const read = await readFile(file), no = refuse(read)
        if (no) throw new Error(no)
        const saved = await call('attachments.add', read)
        setFiles((f) => [...f, saved])
      } catch (e) { problems.push((e as Error).message) }
    }
    if (problems.length) throw new Error(problems.join('\n'))
  })
  return {
    files, add, dragging, clear: () => setFiles([]), remove: (id: string) => setFiles((f) => f.filter((x) => x.id !== id)),
    drop: {
      onDragOver: (e: DragEvent) => { if (!off && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } },
      onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) },
      onDrop: (e: DragEvent) => { e.preventDefault(); setDragging(false); if (!off) add(e.dataTransfer.files) }
    },
    paste: (e: ClipboardEvent) => { if (!off && e.clipboardData.files.length) { e.preventDefault(); add(e.clipboardData.files) } }
  }
}
type Attachments = ReturnType<typeof useAttachments>

export const AttachedFiles = ({ of }: { of: Attachments }) => of.files.length > 0 && (
  <ul className="files">{of.files.map((f) => <li key={f.id}><Icon name="file" />{f.name} <span className="hint">{formatSize(f.size)}</span><button type="button" className="ghost" aria-label={`Remove ${f.name}`} onClick={() => of.remove(f.id)}><Icon name="close" /></button></li>)}</ul>
)

export function AttachButton({ of, disabled }: { of: Attachments; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  return <>
    <input ref={input} type="file" multiple hidden onChange={(e) => { of.add([...(e.target.files ?? [])]); e.target.value = '' }} />
    <button type="button" className="ghost" aria-label="Attach files" title="Attach text, code, PDF or images" disabled={disabled} onClick={() => input.current?.click()}><Icon name="clip" /></button>
  </>
}
