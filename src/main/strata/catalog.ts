import type { LoadKey } from '../../shared/load'

/** Strata has one engine package for each kind of model. */
export type Engine = 'q4_lite' | 'strata' | 'inkling2' | 'glimmer'
export interface FileOffer { name: string; url: string; size: number; sha256: string }
export interface ModelOffer {
  /** Family and version, for example qwen4-35b-a3b/UD-IQ4_XS. */
  id: string
  name: string; by: string; licence: string; page: string
  /** Strata's names for them. */
  family: string; build: string
  /** What sets this version apart, in a few words. */
  about: string
  engine: Engine
  /** Cards it really ran on with Zorqel: an answer, a tool call and a task in Brain. Without one it is not offered. */
  ran: string[]
  context: number
  /** The first one is the model itself. */
  files: FileOffer[]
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
  /** all: it must fit on the graphics card as a whole to be fast. copy: the memory holds the whole model too when it does not. */
  fit?: 'all' | 'copy'
}

const hf = (repo: string, revision: string, file: string) => `https://huggingface.co/${repo}/resolve/${revision}/${file}`
const COMMON: LoadKey[] = ['context', 'drafting', 'pictures', 'answers', 'thinkingLimit', 'fitOutput', 'temperature', 'topP', 'topK', 'minP', 'silence']
type Version = [build: string, about: string, ran: string[], ...files: FileOffer[]]
const family = (of: Omit<ModelOffer, 'id' | 'build' | 'about' | 'ran' | 'files'>, versions: Version[]): ModelOffer[] =>
  versions.map(([build, about, ran, ...files]) => ({ ...of, id: `${of.family}/${build}`, build, about, ran, files }))

const QWEN4 = 'unsloth/Qwen4-35B-A3B-GGUF', QWEN4_AT = '3260a77d6f04ad2a5b227b1915b6a1d148140fad', QWEN4_NEW = 'e1bd2361e113c6445bcacb4f1f9c8b99e46a2dda'
/** The second file is the same for all versions of Qwen4. */
const qwen4 = (build: string, revision: string, size: number, sha256: string): [FileOffer, FileOffer] => {
  const at = (n: 1 | 2) => `Qwen4-35B-A3B-${build}-0000${n}-of-00002.gguf`
  return [{ name: at(1), url: hf(QWEN4, revision, `${build}/${at(1)}`), size, sha256 }, { name: at(2), url: hf(QWEN4, revision, `${build}/${at(2)}`), size: 11_520_258_240, sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' }]
}
const one = (repo: string, revision: string) => (name: string, size: number, sha256: string): FileOffer => ({ name, url: hf(repo, revision, name), size, sha256 })
const qwen36 = one('unsloth/Qwen3.6-35B-A3B-MTP-GGUF', '5bc3e238d916f48a861bac2f8a1990a0e9b7e98d')
const ornith = one('ornith-ai/Ornith-1.5-35B-A3B-GGUF', '12393612fd4f730ff5aadc23e9b8f9648aa49ceb')
const inkling = one('strata-engine/Inkling-2-Mini-Strata', '5623ceb47d7a01db827460ce1c23e7818a75661b')
const muse = one('ISTA-DASLab/Muse-Glimmer-1.5-30B-GSQ-RCO-GGUF', '50d3ef7c9a9df569ab7ada95cb9bd816bb9279e1')

/**
 * What Zorqel knows. The addresses name fixed revisions. The sizes and checksums are those of Hugging Face, and the same as the ones
 * that Strata 0.2.47 expects (read on 2026-12-31).
 */
export const MODELS: ModelOffer[] = [
  ...family({
    family: 'qwen4-35b-a3b', name: 'Qwen4 35B A3B', by: 'Qwen, made smaller by Unsloth', licence: 'Apache 2.0', page: `https://huggingface.co/${QWEN4}`, engine: 'q4_lite', context: 131_072, drafts: 3,
    pictures: { name: 'mmproj-BF16.gguf', url: hf(QWEN4, QWEN4_AT, 'mmproj-BF16.gguf'), size: 902_822_144, sha256: 'db3ccef727493272bd338ca87a3e186caaf5fe442118de1c561f7e07ac15a70e' },
    perToken: { fp16: 20_480, int8: 10_560, k8v4: 8160, q4_0: 5760 },
    fields: [...COMMON, 'memory', 'reserve', 'effort', 'effortPosition', 'contextOnCard', 'pictureTokens', 'draftSure', 'draftWords']
  }, [
    ['UD-IQ4_XS', '4 bits, the balanced one', ['RX 7800 XT'], ...qwen4('UD-IQ4_XS', QWEN4_AT, 20_516_282_464, '9ac1d6d207656af457571f7acd06896f0af1a71c40cd14ea1c99d2c1d2bd1832')],
    ['UD-IQ3_XXS', '3 bits, smaller and less exact', [], ...qwen4('UD-IQ3_XXS', QWEN4_NEW, 17_301_864_544, '0a55bfdb706aef740d138c4d1c4c0ac19ca4d715eaf5c37523bb0a028edc20e4')],
    ['UD-Q4_K_XL', '4 bits, larger and more exact', [], ...qwen4('UD-Q4_K_XL', QWEN4_NEW, 25_096_552_544, 'a890a0e126b81d9718d67d35f848c6e92d63d25e34984d4d2d663cedb40fd9ce')]
  ]),
  ...family({
    family: 'qwen36', name: 'Qwen3.6 35B A3B', by: 'Qwen, made smaller by Unsloth', licence: 'Apache 2.0', page: 'https://huggingface.co/unsloth/Qwen3.6-35B-A3B-MTP-GGUF', engine: 'strata', context: 131_072, drafts: 2, fit: 'copy',
    pictures: qwen36('mmproj-F16.gguf', 899_283_584, '71f3cbc1f7cc0f30d09d41cfa924c0060827ebc33bf15ace7e86661e856f0160'), perToken: { fp16: 24_576 }, fields: [...COMMON, 'pictureTokens']
  }, [
    ['UD-Q4_K_XL', '4 bits, the smallest', [], qwen36('Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf', 22_853_663_008, '55983c5a75a1ab969824077b3bb3de4146e82a9234072b48ad4e8f92ad3fe9f1')],
    ['UD-Q6_K_XL', '6 bits, more exact', [], qwen36('Qwen3.6-35B-A3B-UD-Q6_K_XL.gguf', 32_611_711_264, '35fce994cd36104a7dc1bd8a4bdf13778145664c00fdef6773aebc9246e5019c')],
    ['Q8_0', '8 bits, almost like the original', [], qwen36('Qwen3.6-35B-A3B-Q8_0.gguf', 37_801_097_504, 'c1283d8b80c3e38b2735ddbc9766d3b3126f44d6c484be419d4e101d09a76131')]
  ]),
  ...family({
    family: 'ornith', name: 'Ornith 1.5 35B', by: 'Ornith AI', licence: 'MIT', page: 'https://huggingface.co/ornith-ai/Ornith-1.5-35B-A3B-GGUF', engine: 'strata', context: 131_072, drafts: 2, fit: 'copy',
    pictures: ornith('mmproj-Ornith-1.5-35B-BF16.gguf', 902_822_240, '1921a36a85aee56cd2abd27f46701802c9d85a33474792e600df6c3b282a135d'), perToken: { fp16: 24_576 }, fields: [...COMMON, 'pictureTokens']
  }, [
    ['Q4_K_M', '4 bits, the smallest', [], ornith('Ornith-1.5-35B-Q4_K_M.gguf', 21_713_463_040, '42739874cc2ccfdb8523b23fbe52e29b2a7555c8176737ca9ca0b5d59859d41f')],
    ['Q5_K_M', '5 bits, more exact', [], ornith('Ornith-1.5-35B-Q5_K_M.gguf', 25_347_532_544, '91df97de5845100e850b4b5ec5ff35695382020b880fad6f7f51787b3a953bd0')],
    ['Q6_K', '6 bits', [], ornith('Ornith-1.5-35B-Q6_K.gguf', 29_208_731_392, '15d4658bbfc9c6034621729c15bbb50662c82b32a7ddd9624a1e545a74bdbb4b')],
    ['Q8_0', '8 bits, almost like the original', [], ornith('Ornith-1.5-35B-Q8_0.gguf', 37_802_149_280, 'de46c4baf4b4dd85ea438bb0f757f21c38841a353506579979bba114311658c3')]
  ]),
  ...family({
    family: 'inkling-2-mini', name: 'Inkling 2 Mini', by: 'Thinking Machines, made smaller by the Strata project', licence: 'Apache 2.0', page: 'https://huggingface.co/strata-engine/Inkling-2-Mini-Strata', engine: 'inkling2', context: 131_072, drafts: 1,
    pictures: inkling('Inkling-2-Mini-Vision-v2.strata', 636_551_168, '34a176505276729b58744fc9ee40a5005bbff9a590d8e1f7dbe82baf33ef07d5'),
    // The engine looks for exactly this name.
    drafter: { name: 'dflash2.safetensors', url: hf('strata-engine/Inkling-2-Mini-DFlash2', '04ecd36faef74e696f0a7b6b3c119264442a6234', 'Inkling-2-Mini-DFlash2-mix.safetensors'), size: 551_600_700, sha256: 'cf7dbb08560dfd99544af0cdbab2915406fc571f516b19aff0fe113b9458d387' },
    perToken: { fp16: 32_768 }, fields: COMMON
  }, ([
    ['SQ-10', 'the smallest and fastest', [], inkling('Inkling-2-Mini-SQ-10.strata', 10_471_526_400, 'ac4d452ad03e4930abd9d46f9c5eec22b2f75a1da45a1e49bd24ccd58b065934')],
    ['SQ-15', 'the balanced one', [], inkling('Inkling-2-Mini-SQ-15.strata', 14_348_316_672, '2ea32eed533afba257e2cbee7b073dc2c3da80fe55d1d2d794779b5498e30737')],
    ['SQ-20', 'almost like the original', [], inkling('Inkling-2-Mini-SQv2-20.strata', 19_374_768_128, '429671f8eb5b50e593856e6eb82ebb7da9d1f07e99b553438b196f72cc86a6d6')]
  ] as Version[]).map(([build, about, ran, model]): Version => [build, about, ran, model!, inkling('tokenizer.json', 26_178_678, '7f332727f9a3f093dd452a39cc978e6757627e5dad1b0673aa4e75174f236dd6')])),
  ...family({
    family: 'glimmer', name: 'Muse Glimmer 1.5 30B', by: 'Meta, made smaller by ISTA DASLab', licence: "Apache 2.0, with Meta's rules for use", page: 'https://huggingface.co/ISTA-DASLab/Muse-Glimmer-1.5-30B-GSQ-RCO-GGUF', engine: 'glimmer', context: 131_072, drafts: 1, fit: 'all',
    pictures: muse('mmproj-Muse-Glimmer-1.5-30B-Q8_0.gguf', 2_055_298_080, '8934867026bc5c3a34ae42a2fc56b122c30c4e3e8c6724c3ec5ab598371dc107'),
    drafter: muse('dflash-Muse-Glimmer-1.5-30B-Q4_K.gguf', 1_645_665_280, 'c3e5501f312c505bd77debe4094e45a192aa7b06ec0d7e3a7a3ce0492b15d076'), fields: COMMON
  }, [
    ['GSQ-RCO-IQ2_XS', '2.5 bits, the smallest', [], muse('Muse-Glimmer-1.5-30B-GSQ-RCO-IQ2_XS.gguf', 10_989_277_440, '06ad2611f6118d314d478f52d9b99bc74e58e6185b6f7fe923e3d97ce81f9484')],
    ['GSQ-RCO-IQ3_XXS', '3 bits, the balanced one', [], muse('Muse-Glimmer-1.5-30B-GSQ-RCO-IQ3_XXS.gguf', 12_627_774_976, '744d7b43e7b256047920671588dc3e6ad6fb23b99f5cc68e512cfc856c620762')],
    ['GSQ-RCO-IQ3_S', '3.25 bits, more exact', [], muse('Muse-Glimmer-1.5-30B-GSQ-RCO-IQ3_S.gguf', 13_442_362_880, '646f88d3fc5837a5d1c2a5e698c26669c800ca3a693ad069301708849ea984a5')]
  ])
]
/** The first model that Zorqel offered. An installation of 0.2.0-beta from before the others has this one. */
export const FIRST = MODELS[0]!
