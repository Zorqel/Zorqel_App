import { RECOMMENDED, type LoadSettings } from '../../shared/load'

/** Files that some settings need. null: not there. */
export interface Parts {
  /** The folder with the draft layer, and how many tokens it guesses when the user chose nothing. */
  draft: { folder: string; ahead: number } | null
  pictures: { file: string } | null
}
const NO_PARTS: Parts = { draft: null, pictures: null }

/** 'pictures': the processor reads them. true: also without the other extras. */
export type Plain = boolean | 'pictures'
/** Tried one after the other when memory runs out. The first is what the user chose. */
export const LEVELS: { args: Record<string, number>; plain?: Plain }[] = [
  { args: {} }, { args: { '--vram-reserve-mib': 2048, '--kv-resident': 16_384 } }, { args: { '--vram-reserve-mib': 2048, '--kv-resident': 16_384 }, plain: 'pictures' }, { args: { '--vram-reserve-mib': 2048, '--kv-resident': 16_384 }, plain: true },
  { args: { '--vram-reserve-mib': 2048, '--kv-resident': 16_384, '--max-context': 65_536 }, plain: true }, { args: { '--vram-reserve-mib': 3072, '--kv-resident': 8192, '--max-context': 32_768 }, plain: true }
]
/** Below this context the engine keeps everything on the graphics card. */
const SPLITS_FROM = 65_536

export type Profile = Record<string, unknown> & { args: string[] }
const valueOf = (args: string[], name: string): number | null => { const i = args.indexOf(name); return i < 0 ? null : Number(args[i + 1]) }

/**
 * Strata's own settings for this model, then the user's choice, then less when memory is short, with Zorqel's rules on top.
 * Only what is named here can change. No key is written here.
 */
export function profile(own: Record<string, unknown>, lower: Record<string, number>, set: LoadSettings = RECOMMENDED, parts: Parts = NO_PARTS, plain: Plain = false): Profile {
  const { api_key: _key, ...rest } = own, args = Array.isArray(own.args) ? own.args.map(String) : [], more: Record<string, unknown> = {}
  const put = (name: string, value: number | string) => { const i = args.indexOf(name); if (i >= 0) args[i + 1] = String(value); else args.push(name, String(value)) }
  if (set.context !== null) {
    put('--max-context', set.context)
    if (set.context < SPLITS_FROM && args.includes('--kv-resident')) args.splice(args.indexOf('--kv-resident'), 2)
  }
  if (set.contextOnCard !== null) put('--kv-resident', set.contextOnCard)
  if (set.memory !== null) put('--kv', set.memory)
  if (set.reserve !== null) put('--vram-reserve-mib', set.reserve)
  for (const [name, value] of Object.entries(lower)) { const now = valueOf(args, name); put(name, now === null ? value : name === '--vram-reserve-mib' ? Math.max(now, value) : Math.min(now, value)) }
  // Marked as the user's own. Otherwise Strata replaces some values with its own.
  if (set.reserve !== null) more.user_args = ['--vram-reserve-mib', String(valueOf(args, '--vram-reserve-mib'))]

  const ahead = plain === true || !parts.draft ? 0 : set.drafting ?? parts.draft.ahead
  if (ahead) Object.assign(more, { drafting: 'mtp', mtp: true, qwen4_mtp: parts.draft!.folder, qwen4_mtp_mode: 'on', qwen4_mtp_spec: ahead, ...(set.draftSure !== null && { qwen4_mtp_min_p: set.draftSure }) })
  if (parts.pictures && set.pictures !== 'off') {
    const card = set.pictures !== 'processor' && !plain, reader = `${String(own.exe).split('/')[0]}/strata-vision`
    args.push('--vision')
    more.vision = { exe: card && own.backend === 'hip' ? `${reader}-hip` : reader, cpu_exe: reader, mmproj: parts.pictures.file, model: args[args.indexOf('--native') + 1], gpu: card, max_tokens: set.pictureTokens ?? 1024 }
  }
  if (set.answers !== null && set.answers > 1 && plain !== true) more.parallel = set.answers
  // Strata believes "thinking" only when it fits to the last one.
  if (set.effort !== null) { const thinking = set.effort === 'off' ? 'off' : 'on'; Object.assign(more, { effort: set.effort, thinking, ui_thinking_written: thinking }) }
  if (set.effortPosition !== null) more.effort_position = set.effortPosition
  if (set.thinkingLimit) more.reasoning_budget_tokens = set.thinkingLimit
  if (set.fitOutput !== null) more.fit_max_tokens = set.fitOutput
  if (set.silence !== null) more.engine_silence_s = set.silence
  const sampling = Object.fromEntries(([['temperature', set.temperature], ['top_p', set.topP], ['top_k', set.topK], ['min_p', set.minP]] as const).filter(([, v]) => v !== null))
  if (Object.keys(sampling).length) more.sampling = { ...(own.sampling as object | undefined), ...sampling }
  // No conversation on the disk, no repairs that nobody sees, and no browser window.
  return { ...rest, ...more, args, host: '127.0.0.1', open_browser: false, conversation_spill_persist: false, tool_call_recovery: false, tool_markup_retry: false }
}

/** What runs with less than was chosen, in plain words. */
export function less(want: Profile, used: Profile): string[] {
  const out: string[] = [], both = (name: string) => [valueOf(want.args, name), valueOf(used.args, name)] as const, n = (v: number | null) => (v ?? 0).toLocaleString('en-US')
  const [context, smaller] = both('--max-context'), [free, more] = both('--vram-reserve-mib'), [stay, fewer] = both('--kv-resident')
  if (context !== smaller) out.push(`a context of ${n(smaller)} instead of ${n(context)} tokens`)
  if (want.qwen4_mtp && !used.qwen4_mtp) out.push('no drafting')
  if (want.parallel && !used.parallel) out.push('one answer at a time')
  if ((want.vision as any)?.gpu && !(used.vision as any)?.gpu) out.push('pictures read by the processor')
  if (free !== more) out.push(`${((more ?? 0) / 1024).toFixed(1)} GB of graphics memory left free`)
  if (stay !== fewer) out.push(`only ${n(fewer)} tokens of the conversation on the graphics card`)
  return out
}
