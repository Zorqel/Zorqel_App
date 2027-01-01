const WORDS: Record<string, string> = { en: 'the and is of to you that with for this', fr: 'le la les est et vous que pour dans une', de: 'der die das und ist nicht mit ein für sie', es: 'el los es y que para una con por las', it: 'il che di è per una con sono gli della', pt: 'os que é para uma com não você em do', nl: 'de het een van en dat niet met voor je' }
/** A guess, good enough to choose a voice. */
export function languageOf(text: string): string {
  for (const [lang, letters] of [['ar', /[\u0600-\u06ff]/g], ['ru', /[\u0400-\u04ff]/g], ['ja', /[\u3040-\u30ff]/g], ['ko', /[\uac00-\ud7af]/g], ['zh', /[\u4e00-\u9fff]/g], ['el', /[\u0370-\u03ff]/g], ['he', /[\u0590-\u05ff]/g]] as const) if ((text.match(letters)?.length ?? 0) > text.length / 5) return lang
  const said = text.toLowerCase().match(/\p{L}+/gu) ?? [], score = (list: string) => { const set = new Set(list.split(' ')); return said.filter((w) => set.has(w)).length }
  return Object.entries(WORDS).map(([lang, list]) => [lang, score(list)] as const).reduce((a, b) => (b[1] > a[1] ? b : a))[0]
}
/** What a person would read: no code, no signs of Markdown. In short parts, because long ones can break off. */
export function toSpeak(text: string): string[] {
  const plain = text.replace(/```[\s\S]*?(```|$)/g, '\n').replace(/`([^`]*)`/g, '$1').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '').replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '').replace(/[|*_~#]+/g, ' ')
  return plain.split(/(?<=[.!?:;。！？])\s+|\n+/).flatMap((s) => s.trim().match(/.{1,220}(\s|$)|.{1,220}/gs) ?? []).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => /[\p{L}\p{N}]/u.test(s))
}

/** The text as a quotation for the message box. */
export const quoted = (text: string): string => `${(text.length > 4000 ? `${text.slice(0, 4000)}…` : text).trim().split('\n').map((l) => `> ${l}`.trimEnd()).join('\n')}\n\n`
