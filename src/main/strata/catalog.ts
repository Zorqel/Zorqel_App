import type { LoadKey } from '../../shared/load'
import { VERSIONS, type Pin } from './versions'

/** Strata has one engine package for each kind of model. */
export type Engine = 'q4_lite' | 'strata' | 'inkling2' | 'glimmer' | 'hy4' | 'ling32' | 'nemochonk' | 'dsv41'
export interface FileOffer { name: string; url: string; size: number; sha256: string; /** It is stored in several pieces, which are put together. */ pieces?: FileOffer[] }
export interface ModelOffer {
  /** Family and version, for example qwen4-35b-a3b/UD-IQ4_XS. */
  id: string
  /** What it stands under in the menu of models. Several families can be one model. */
  group: string; model: string
  name: string; by: string; licence: string; page: string
  /** Strata's names for them. */
  family: string; build: string
  /** The name in the menu of versions, and what sets it apart. */
  label: string; about: string
  engine: Engine
  /** Cards it ran on with Zorqel. */
  ran: string[]
  context: number
  /** The first one is the model itself. */
  files: FileOffer[]
  /** Bytes that must fit into graphics memory and memory. */
  memory: number
  /** The part that reads pictures. */
  pictures?: FileOffer
  /** A small extra model that guesses ahead. Without one it is inside the model file, or there is none. */
  drafter?: FileOffer
  /** How many tokens it guesses ahead when nothing was chosen. */
  drafts?: number
  /** Bytes that one token of a conversation takes, for each way to keep it. */
  perToken?: Record<string, number>
  /** Settings of this kind of model. */
  fields: LoadKey[]
  /** Strata's set-up decides on pictures and drafting, and their files are among the model's. */
  whole?: boolean
  /** Without it, a part that is not on the graphics card is computed by the processor at a bearable speed. dense: it gets very slow. copy: the memory holds the whole model then. */
  fit?: 'dense' | 'copy'
  /** GB of memory that must stay for Windows, the conversation and the engine. */
  spare?: number
  /** A file that the user chose. Its checksum is not known, and the engine runs it like the nearest build it knows. */
  own?: boolean
}

const file = ([name, at, size, sha256, pieces]: Pin): FileOffer => ({ name, url: at ? `https://huggingface.co/${at}` : '', size, sha256, ...(pieces && { pieces: pieces.map(file) }) })
const hf = (name: string, at: string, size: number, sha256: string) => file([name, at, size, sha256])
const ANSWERS: LoadKey[] = ['context', 'thinkingLimit', 'fitOutput', 'temperature', 'topP', 'topK', 'minP', 'silence'], COMMON: LoadKey[] = [...ANSWERS, 'drafting', 'pictures', 'answers']
const page = (repo: string) => `https://huggingface.co/${repo}`

type Family = Omit<ModelOffer, 'id' | 'family' | 'build' | 'label' | 'about' | 'ran' | 'files' | 'memory'>
const FLASH = { group: 'qwen3.8-flash-next', model: 'Qwen3.8 Flash Next', engine: 'strata' as const, context: 131_072, whole: true, fields: ANSWERS, spare: 14 }
const QWEN36 = { group: 'qwen3.6-35b-a3b', model: 'Qwen3.6 35B A3B', engine: 'strata' as const, context: 131_072, drafts: 2, fit: 'copy' as const, perToken: { fp16: 24_576 }, fields: [...COMMON, 'pictureTokens' as const] }
const BIG = { context: 131_072, whole: true, fields: ANSWERS }
/** What all versions of a family have in common. The order is the one in the menu of models. */
const FAMILIES: Record<string, Family> = {
  qwen: { ...FLASH, name: 'Qwen3.8 Flash Next', by: 'Qwen, made smaller by ISTA DASLab', licence: 'Apache 2.0', page: page('ISTA-DASLab/Qwen3.8-Flash-Next-GSQ-RCO-GGUF') },
  coder: { ...FLASH, name: 'Qwen3.8 Flash Next Coder', by: 'Qwen, changed by ISTA DASLab', licence: 'Apache 2.0', page: page('ISTA-DASLab/Qwen3.8-Flash-Next-GSQ-RCO-Coder-GGUF') },
  swift: { ...FLASH, name: 'Swift 1.5', by: 'Qwen, changed by UkisAI', licence: 'Swift Open License 1.0', page: page('ukisai/Swift-1.5-Qwen3.8-Flash-Next-GSQ-RCO-GGUF') },
  unsloth: { ...FLASH, name: 'Qwen3.8 Flash Next', by: 'Qwen, made smaller by Unsloth', licence: 'Qwen Community License 1.0', page: page('unsloth/Qwen3.8-Flash-Next-GGUF') },
  gyro: { ...FLASH, name: 'Qwen3.8 Flash Next', by: 'Qwen, made smaller by agentionai', licence: 'Qwen Community License 1.0', page: page('agentionai/Qwen3.8-Flash-Next-Gyro-GGUF') },
  qwen36: {
    ...QWEN36, name: 'Qwen3.6 35B A3B', by: 'Qwen, made smaller by Unsloth', licence: 'Apache 2.0', page: page('unsloth/Qwen3.6-35B-A3B-MTP-GGUF'),
    pictures: hf('mmproj-F16.gguf', 'unsloth/Qwen3.6-35B-A3B-MTP-GGUF/resolve/5bc3e238d916f48a861bac2f8a1990a0e9b7e98d/mmproj-F16.gguf', 899_283_584, '71f3cbc1f7cc0f30d09d41cfa924c0060827ebc33bf15ace7e86661e856f0160')
  },
  ornith: {
    ...QWEN36, name: 'Ornith 1.5 35B', by: 'Ornith AI', licence: 'MIT', page: page('ornith-ai/Ornith-1.5-35B-A3B-GGUF'),
    pictures: hf('mmproj-Ornith-1.5-35B-BF16.gguf', 'ornith-ai/Ornith-1.5-35B-A3B-GGUF/resolve/12393612fd4f730ff5aadc23e9b8f9648aa49ceb/mmproj-Ornith-1.5-35B-BF16.gguf', 902_822_240, '1921a36a85aee56cd2abd27f46701802c9d85a33474792e600df6c3b282a135d')
  },
  'hy4-flash': { ...BIG, group: 'hy4-flash', model: 'Hy4 Flash', name: 'Hy4.1 Flash', by: 'Tencent, made smaller by ISTA DASLab', licence: 'Tencent Hy License', page: page('ISTA-DASLab/Hy4.1-flash-GSQ-RCO-GGUF'), engine: 'hy4' },
  'inkling-2-mini': {
    group: 'inkling-2-mini', model: 'Inkling 2 Mini', name: 'Inkling 2 Mini', by: 'Thinking Machines, made smaller by the Strata project', licence: 'Apache 2.0', page: page('strata-engine/Inkling-2-Mini-Strata'), engine: 'inkling2', context: 131_072, drafts: 1, perToken: { fp16: 32_768 }, fields: COMMON,
    pictures: hf('Inkling-2-Mini-Vision-v2.strata', 'strata-engine/Inkling-2-Mini-Strata/resolve/5623ceb47d7a01db827460ce1c23e7818a75661b/Inkling-2-Mini-Vision-v2.strata', 636_551_168, '34a176505276729b58744fc9ee40a5005bbff9a590d8e1f7dbe82baf33ef07d5'),
    // The engine looks for exactly this name.
    drafter: hf('dflash2.safetensors', 'strata-engine/Inkling-2-Mini-DFlash2/resolve/04ecd36faef74e696f0a7b6b3c119264442a6234/Inkling-2-Mini-DFlash2-mix.safetensors', 551_600_700, 'cf7dbb08560dfd99544af0cdbab2915406fc571f516b19aff0fe113b9458d387')
  },
  'ling-3.2-air': { ...BIG, group: 'ling-3.2-air', model: 'Ling 3.2 Air', name: 'Ling 3.2 Air', by: 'inclusionAI, made smaller by the Strata project', licence: 'MIT', page: page('strata-engine/Ling-3.2-Air-Strata'), engine: 'ling32' },
  nemochonk: { ...BIG, group: 'nemochonk', model: 'NemoChonk Nano 95B A7B', name: 'NemoChonk Nano 95B A7B', by: 'Mistral AI, made smaller by the Strata project', licence: 'Mistral 5 Ecosystem Open-Weight License', page: page('strata-engine/NemoChonk-Nano-95B-A7B-Preview-Strata'), engine: 'nemochonk' },
  'qwen4-35b-a3b': {
    group: 'qwen4-35b-a3b', model: 'Qwen4 35B A3B', name: 'Qwen4 35B A3B', by: 'Qwen, made smaller by Unsloth', licence: 'Apache 2.0', page: page('unsloth/Qwen4-35B-A3B-GGUF'), engine: 'q4_lite', context: 131_072, drafts: 3,
    pictures: hf('mmproj-BF16.gguf', 'unsloth/Qwen4-35B-A3B-GGUF/resolve/3260a77d6f04ad2a5b227b1915b6a1d148140fad/mmproj-BF16.gguf', 902_822_144, 'db3ccef727493272bd338ca87a3e186caaf5fe442118de1c561f7e07ac15a70e'),
    perToken: { fp16: 20_480, int8: 10_560, k8v4: 8160, q4_0: 5760 },
    fields: [...COMMON, 'memory', 'reserve', 'effort', 'effortPosition', 'contextOnCard', 'pictureTokens', 'draftSure', 'draftWords']
  },
  glimmer: {
    group: 'glimmer', model: 'Muse Glimmer 1.5 30B', name: 'Muse Glimmer 1.5 30B', by: 'Meta, made smaller by ISTA DASLab', licence: "Apache 2.0, with Meta's rules for use", page: page('ISTA-DASLab/Muse-Glimmer-1.5-30B-GSQ-RCO-GGUF'), engine: 'glimmer', context: 131_072, drafts: 1, fit: 'dense', fields: COMMON,
    pictures: hf('mmproj-Muse-Glimmer-1.5-30B-Q8_0.gguf', 'ISTA-DASLab/Muse-Glimmer-1.5-30B-GSQ-RCO-GGUF/resolve/50d3ef7c9a9df569ab7ada95cb9bd816bb9279e1/mmproj-Muse-Glimmer-1.5-30B-Q8_0.gguf', 2_055_298_080, '8934867026bc5c3a34ae42a2fc56b122c30c4e3e8c6724c3ec5ab598371dc107'),
    drafter: hf('dflash-Muse-Glimmer-1.5-30B-Q4_K.gguf', 'ISTA-DASLab/Muse-Glimmer-1.5-30B-GSQ-RCO-GGUF/resolve/50d3ef7c9a9df569ab7ada95cb9bd816bb9279e1/dflash-Muse-Glimmer-1.5-30B-Q4_K.gguf', 1_645_665_280, 'c3e5501f312c505bd77debe4094e45a192aa7b06ec0d7e3a7a3ce0492b15d076')
  },
  deepseek41: { ...BIG, group: 'deepseek-v4.1-flash', model: 'DeepSeek V4.1 Flash', name: 'DeepSeek V4.1 Flash', by: 'DeepSeek, made smaller by ISTA DASLab', licence: 'MIT', page: page('ISTA-DASLab/DeepSeek-V4.1-Flash-1214-GSQ-RCO-GGUF'), engine: 'dsv41' }
}
const RAN: Record<string, string[]> = { 'qwen4-35b-a3b/UD-IQ4_XS': ['RX 7800 XT'] }

export const MODELS: ModelOffer[] = Object.entries(FAMILIES).flatMap(([family, of]) => VERSIONS.filter((v) => v.family === family).map((v) => {
  const id = `${family}/${v.build}`
  return { ...of, ...(v.by && { by: v.by }), ...(v.page && { page: v.page }), id, family, build: v.build, label: v.label, about: v.about, memory: v.memory, files: v.files.map(file), ran: RAN[id] ?? [] }
}))
/** The first model that Zorqel offered, and the one it starts with. An installation from before the others has this one. */
export const FIRST = MODELS.find((m) => m.id === 'qwen4-35b-a3b/UD-IQ4_XS')!
