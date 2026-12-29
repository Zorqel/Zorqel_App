import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import { Marked } from 'marked'
import { memo, useMemo } from 'react'
import { call } from './api'

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const PREVIEWABLE = ['html', 'svg', 'markdown', 'md']

const marked = new Marked({
  gfm: true,
  renderer: {
    code({ text, lang }) {
      const language = (lang ?? '').trim().split(/\s/)[0]!.toLowerCase()
      const known = hljs.getLanguage(language)
      const body = known && text.length < 60_000 ? hljs.highlight(text, { language, ignoreIllegals: true }).value : escape(text)
      const kind = PREVIEWABLE.includes(language) ? language : /^\s*<svg[\s>]/i.test(text) ? 'svg' : null
      return `<div class="code"><div class="code-bar"><span>${escape(language || 'text')}</span>${kind ? `<button type="button" data-act="preview" data-kind="${kind}">Preview</button>` : ''}<button type="button" data-act="copy">Copy</button></div><pre tabindex="0"><code>${body}\n</code></pre></div>`
    },
    // Raw HTML from a model is shown as text, never built into the page.
    html({ text }) { return escape(text) },
    // Remote images are blocked, because loading one could leak information. The link is shown instead.
    image({ href, text }) { return `<a href="${escape(href)}">${escape(text || 'Image')} (image link)</a>` },
    table(token) {
      const cell = (tag: string, c: { tokens: any[]; align: string | null }) => `<${tag}${c.align ? ` class="align-${c.align}"` : ''}>${this.parser.parseInline(c.tokens)}</${tag}>`
      return `<div class="table" tabindex="0"><table><thead><tr>${token.header.map((c) => cell('th', c)).join('')}</tr></thead><tbody>${token.rows.map((r) => `<tr>${r.map((c) => cell('td', c)).join('')}</tr>`).join('')}</tbody></table></div>`
    }
  }
})

export function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false }), { FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed', 'img', 'video', 'audio', 'svg', 'math'], FORBID_ATTR: ['style', 'id', 'name'] })
}

export const Markdown = memo(function Markdown({ text, onPreview }: { text: string; onPreview?: (kind: string, source: string) => void }) {
  const html = useMemo(() => renderMarkdown(text), [text])
  return (
    <div
      className="md"
      onClick={(event) => {
        const target = event.target as HTMLElement
        const link = target.closest('a')
        if (link) { event.preventDefault(); void call('app.openLink', link.getAttribute('href') ?? '').catch(() => {}); return }
        const button = target.closest<HTMLButtonElement>('button[data-act]')
        if (!button) return
        const source = button.closest('.code')?.querySelector('code')?.textContent?.replace(/\n$/, '') ?? ''
        if (button.dataset.act === 'copy') void copy(source).then((ok) => { button.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => { button.textContent = 'Copy' }, 1500) })
        else onPreview?.(button.dataset.kind!, source)
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
})

export async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { return false }
}
