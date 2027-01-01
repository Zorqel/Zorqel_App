import { RECOMMENDED, type LoadSettings } from '../../shared/load'
import type { Engine } from './catalog'

/** Files that some settings need. null: not there. */
export interface Parts {
  /** The folder with the draft layer, and how many tokens it guesses when the user chose nothing. */
  draft: { folder: string; ahead: number } | null
  /** The extra model that guesses ahead, for the engines that take one. */
  drafter?: string | null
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
/** For the other engines, which share the memory out themselves. Only what they all understand gets less. */
const OTHERS: typeof LEVELS = [
  { args: {} }, { args: {}, plain: 'pictures' }, { args: { context: 65_536 }, plain: 'pictures' }, { args: { context: 65_536 }, plain: true }, { args: { context: 32_768 }, plain: true }, { args: { context: 16_384 }, plain: true }
]
export const levelsOf = (engine: Engine): typeof LEVELS => (engine === 'q4_lite' ? LEVELS : OTHERS)
/** Below this context the engine keeps everything on the graphics card. */
const SPLITS_FROM = 65_536

export type Profile = Record<string, unknown> & { args: string[] }
const valueOf = (args: string[], name: string): number | null => { const i = args.indexOf(name); return i < 0 ? null : Number(args[i + 1]) }

/** Settings that the server handles, so they are the same for each engine. */
function served(own: Record<string, unknown>, set: LoadSettings): Record<string, unknown> {
  const sampling = Object.fromEntries(([['temperature', set.temperature], ['top_p', set.topP], ['top_k', set.topK], ['min_p', set.minP]] as const).filter(([, v]) => v !== null))
  return { ...(set.thinkingLimit && { reasoning_budget_tokens: set.thinkingLimit }), ...(set.fitOutput !== null && { fit_max_tokens: set.fitOutput }), ...(set.silence !== null && { engine_silence_s: set.silence }), ...(Object.keys(sampling).length && { sampling: { ...(own.sampling as object | undefined), ...sampling } }) }
}
/** No conversation on the disk, no repairs that nobody sees, and no browser window. */
const RULES = { host: '127.0.0.1', open_browser: false, conversation_spill_persist: false, tool_call_recovery: false, tool_markup_retry: false }

/** Models where Strata's set-up decides on everything but the size of the conversation and how it answers. */
function whole(own: Record<string, unknown>, lower: Record<string, number>, set: LoadSettings): Profile {
  const { api_key: _key, ...rest } = own, args = Array.isArray(own.args) ? own.args.map(String) : [], at = ['--max-context', '--ctx', '--context'].map((n) => args.indexOf(n)).find((i) => i >= 0)
  if (at !== undefined) args[at + 1] = String(Math.min(set.context ?? Number(args[at + 1]), lower.context ?? Infinity))
  else if (set.context !== null) args.push('--max-context', String(Math.min(set.context, lower.context ?? Infinity)))
  return { ...rest, ...served(own, set), args, ...RULES, conversation_cache_gb: 0 }
}

/** The same for the engines of the other models. Their set-up gives the settings, and only what is named here is changed. */
function others(engine: 'strata' | 'inkling2' | 'glimmer', own: Record<string, unknown>, lower: Record<string, number>, set: LoadSettings, parts: Parts, plain: Plain): Profile {
  const { api_key: _key, ...rest } = own, args = Array.isArray(own.args) ? own.args.map(String) : [], more: Record<string, unknown> = {}
  const put = (name: string, value: number | string) => { const i = args.indexOf(name); if (i >= 0) args[i + 1] = String(value); else args.push(name, String(value)) }
  const drop = (name: string, value = true) => { const i = args.indexOf(name); if (i >= 0) args.splice(i, value ? 2 : 1) }
  const room = engine === 'glimmer' ? '--ctx' : '--max-context', most = Math.min(set.context ?? valueOf(args, room) ?? 131_072, lower.context ?? Infinity)
  put(room, most)
  const drafts = plain !== true && set.drafting !== 0, sees = parts.pictures && set.pictures !== 'off' ? parts.pictures.file : null
  // The card reads pictures, except when the user or a lack of memory says otherwise.
  const card = set.pictures !== 'processor' && !plain, answers = set.answers !== null && plain !== true ? set.answers : 1
  if (engine === 'strata') {
    // The middle way between memory and exactness. The engine's own choice takes twice as much on the card.
    put('--kv', 'fp16')
    if (drafts) put('--mtp', set.drafting ?? 2); else drop('--mtp')
    drop('--vision', false)
    delete rest.vision
    if (sees) {
      const reader = `${String(own.exe).split('/')[0]}/strata-vision`
      args.push('--vision')
      more.vision = { exe: card && own.backend === 'hip' ? `${reader}-hip` : reader, cpu_exe: reader, mmproj: sees, model: args[args.indexOf('--native') + 1], gpu: card, max_tokens: set.pictureTokens ?? 1024 }
    }
    if (answers > 1) more.parallel = answers
  } else if (engine === 'inkling2') {
    for (const name of ['--vision', '--vision-reader', '--draft']) drop(name)
    if (sees) args.push('--vision', sees, '--vision-reader', card ? 'gpu' : 'cpu')
    // "auto": at its first start the engine measures whether guessing ahead helps on this device.
    more.drafting = !drafts || !parts.drafter ? 'off' : set.drafting ? 'dflash2' : 'auto'
    if (more.drafting === 'off') args.push('--draft', 'off')
    else more.env = { ...(own.env as object | undefined), STRATA_INK_DFLASH2: parts.drafter }
    more.parallel = answers
  } else {
    for (const name of ['--mmproj', '--vision-mode', '--draft']) drop(name)
    for (const name of ['glimmer_mmproj', 'glimmer_vision_device', 'glimmer_draft']) delete rest[name]
    // "auto": the reader is only on the card while it reads. This model needs the card for itself.
    const mode = !card ? 'cpu' : set.pictures === 'card' ? 'gpu' : 'auto'
    if (sees) { args.push('--mmproj', sees, '--vision-mode', mode); Object.assign(more, { glimmer_mmproj: sees, glimmer_vision_device: mode }) }
    more.drafting = 'off'
    if (drafts && parts.drafter) { args.push('--draft', parts.drafter); Object.assign(more, { glimmer_draft: parts.drafter, drafting: set.drafting ? 'dflash2' : 'auto' }) }
    put('--parallel', answers)
  }
  // Inkling would keep conversations on the disk under a name of its own.
  return { ...rest, ...more, ...served(own, set), args, ...RULES, ...(engine === 'inkling2' && { conversation_cache_gb: 0 }) }
}

/**
 * Strata's own settings for this model, then the user's choice, then less when memory is short, with Zorqel's rules on top.
 * Only what is named here can change. No key is written here.
 */
export function profile(own: Record<string, unknown>, lower: Record<string, number>, set: LoadSettings = RECOMMENDED, parts: Parts = NO_PARTS, plain: Plain = false, engine: Engine = 'q4_lite', asStrata = false): Profile {
  if (asStrata || (engine !== 'q4_lite' && engine !== 'strata' && engine !== 'inkling2' && engine !== 'glimmer')) return whole(own, lower, set)
  if (engine !== 'q4_lite') return others(engine, own, lower, set, parts, plain)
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
  return { ...rest, ...more, ...served(own, set), args, ...RULES }
}

/** What a set of settings gives, whichever engine it is for. */
function facts(p: Profile) {
  const word = (name: string) => { const i = p.args.indexOf(name); return i < 0 ? null : p.args[i + 1] ?? null }
  return {
    context: valueOf(p.args, '--max-context') ?? valueOf(p.args, '--ctx') ?? valueOf(p.args, '--context'), free: valueOf(p.args, '--vram-reserve-mib'), stay: valueOf(p.args, '--kv-resident'),
    drafts: !!p.qwen4_mtp || !!valueOf(p.args, '--mtp') || (!!p.drafting && p.drafting !== 'off'),
    answers: Math.max(Number(p.parallel ?? 1), valueOf(p.args, '--parallel') ?? 1),
    seesOnCard: !!(p.vision as any)?.gpu || word('--vision-reader') === 'gpu' || ['gpu', 'auto'].includes(word('--vision-mode') ?? '')
  }
}
/** What runs with less than was chosen, in plain words. */
export function less(want: Profile, used: Profile): string[] {
  const out: string[] = [], a = facts(want), b = facts(used), n = (v: number | null) => (v ?? 0).toLocaleString('en-US')
  if (a.context !== b.context) out.push(`a context of ${n(b.context)} instead of ${n(a.context)} tokens`)
  if (a.drafts && !b.drafts) out.push('no drafting')
  if (a.answers > 1 && b.answers === 1) out.push('one answer at a time')
  if (a.seesOnCard && !b.seesOnCard) out.push('pictures read by the processor')
  if (a.free !== b.free) out.push(`${((b.free ?? 0) / 1024).toFixed(1)} GB of graphics memory left free`)
  if (a.stay !== b.stay) out.push(`only ${n(b.stay)} tokens of the conversation on the graphics card`)
  return out
}
