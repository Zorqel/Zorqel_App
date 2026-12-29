import type { Payload } from '../../shared/ipc'

export type NewFile = Payload<'attachments.add'>

async function pdfText(data: Uint8Array): Promise<string> {
  const pdf = await import('pdfjs-dist')
  pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  const task = pdf.getDocument({ data, cMapUrl: '/cmaps/', cMapPacked: true, useSystemFonts: true })
  const doc = await task.promise
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent()
    const text = content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('')
    if (text.trim()) pages.push(`[Page ${i}]\n${text}`)
  }
  await task.destroy()
  return pages.join('\n\n')
}

/** Reads a file inside the sandboxed interface, so an unsafe PDF never reaches the main process. */
export async function readFile(file: File): Promise<NewFile> {
  if (file.size > 50_000_000) throw new Error(`"${file.name}" is too large. The limit is 50 MB.`)
  const data = new Uint8Array(await file.arrayBuffer())
  if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') return { name: file.name, mime: file.type, kind: 'image', text: null, data }
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    let text: string
    try { text = await pdfText(data) } catch (error) { throw new Error(`"${file.name}" could not be read: ${(error as Error).message}`) }
    return { name: file.name, mime: 'application/pdf', kind: 'pdf', text, data: null }
  }
  if (data.subarray(0, 8000).includes(0)) throw new Error(`"${file.name}" is not a text, PDF or image file.`)
  try { return { name: file.name, mime: file.type || 'text/plain', kind: 'text', text: new TextDecoder('utf-8', { fatal: true }).decode(data), data: null } } catch {
    throw new Error(`"${file.name}" is not saved as UTF-8 text.`)
  }
}
