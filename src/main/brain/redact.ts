/** Shown to a cloud model in place of a secret. */
export const REMOVED = '[secret removed by Zorqel]'

const WHOLE = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g, /\bglpat-[A-Za-z0-9_-]{18,}/g,
  /\bsk-[A-Za-z0-9_-]{18,}/g, /\bAIza[A-Za-z0-9_-]{30,}/g, /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, /\bsk_live_[A-Za-z0-9]{16,}/g, /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g
]
const NAMED = /(\b[\w.-]*(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|access[_-]?token)["']?\s*[:=]\s*)(["'])([^"'\r\n]{6,})\2/gi
const IN_URL = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@"']+:)([^\s@/"']{3,})(@)/gi

/** Finds common kinds of secrets. It cannot find all of them, and the app says so. */
export function removeSecrets(text: string): string {
  let out = text
  for (const pattern of WHOLE) out = out.replace(pattern, REMOVED)
  return out.replace(NAMED, (_m, before, quote) => `${before}${quote}${REMOVED}${quote}`).replace(IN_URL, (_m, a, _b, c) => `${a}${REMOVED}${c}`)
}
