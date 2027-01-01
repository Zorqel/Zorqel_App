import { createHash, createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import type { Engine } from './catalog'

/** A version of Strata that was tested with Zorqel. Nothing else is ever installed. */
export interface Release { version: string; /** Number of its control program and engines. */ parts: string; /** The general engine has a number of its own, for each maker of graphics cards. */ general: Partial<Record<string, string>>; files: string; feedHash: string; /** The project's public key for its list of packages (Ed25519). */ key: string; /** Bytes of the control program, and of each engine for each kind of card: to download, and unpacked. To show before. The signed list decides what is taken. */ control: number; sizes: Partial<Record<Engine, Record<string, [number, number]>>> }
/** Newest first. Read from the release on GitHub on 2026-12-31. See docs/DECISIONS.md, D41, D42 and D52. */
export const RELEASES: Release[] = [
  { version: '0.2.47', parts: '0.1.99', general: { hip: '0.1.98', cuda: '0.1.97' }, files: 'https://github.com/Niko1221/Strata/releases/download/v0.2.47/', feedHash: '27646acfcf9501923d771058ba9459765a9a416aa50b95b44634a8e237fc14a6', key: 'KjnXZB0T1r3dmBNot8h+c4rTicRtllg1LH9fUlTw4ZY=', control: 64_452_145, sizes: {
    q4_lite: { hip: [862_001_293, 1_757_158_104], cuda12: [1_202_044_245, 2_105_547_826], cuda13: [702_076_075, 1_163_014_185] },
    strata: { hip: [859_396_568, 1_729_855_440], cuda12: [1_164_205_476, 2_010_730_915], cuda13: [680_746_609, 1_110_457_754] },
    inkling2: { rdna2: [53_128_681, 156_658_972], rdna3: [55_629_405, 168_769_970], rx9070: [54_416_943, 160_006_879], cuda12: [592_706_213, 827_143_186], cuda13: [425_232_851, 557_514_792] },
    glimmer: { hip: [70_846_542, 244_922_290], cuda12: [874_470_737, 1_203_143_349], cuda13: [587_744_978, 736_736_468] },
    hy4: { hip: [82_652_060, 258_553_954], cuda12: [1_231_381_119, 2_002_018_634], cuda13: [782_560_648, 1_212_432_235] },
    ling32: { hip: [66_734_217, 201_604_757], cuda12: [97_717_401, 180_389_145], cuda13: [56_901_141, 91_249_264] },
    nemochonk: { hip: [670_835_024, 1_186_584_099], cuda12: [885_859_414, 1_255_923_605], cuda13: [600_030_781, 757_821_364] },
    dsv41: { hip: [682_433_317, 1_219_422_626], cuda12: [676_337_527, 1_084_674_030], cuda13: [467_345_174, 724_734_989] }
  } }
]

const PACKAGE = z.object({ platform: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().positive(), installed_bytes: z.number().int().positive(), url: z.string(), version: z.string().optional(), backend: z.string().optional(), shape: z.string().optional(), variant: z.string().optional() })
export type Package = z.infer<typeof PACKAGE>
const FEED = z.object({ control: z.object({ version: z.string(), packages: z.array(PACKAGE) }), engine: z.object({ packages: z.array(PACKAGE) }).optional(), shape_engines: z.object({ packages: z.array(PACKAGE) }) })
const SIGNATURE = z.object({ alg: z.literal('ed25519'), key_id: z.string(), value: z.string() })
export type Feed = z.infer<typeof FEED>

/** Reads the list of packages. It must be the one that was tested, and signed with the project's key. */
export function readFeed(release: Release, list: Buffer, signature: string): Feed {
  const wrong = (why: string) => new Error(`The list of packages of Strata ${release.version} is not the one that was tested (${why}), so nothing was installed.`)
  if (createHash('sha256').update(list).digest('hex') !== release.feedHash) throw wrong('checksum')
  const raw = Buffer.from(release.key, 'base64')
  let signed = false
  try {
    const s = SIGNATURE.parse(JSON.parse(signature))
    signed = s.key_id === createHash('sha256').update(raw).digest('hex').slice(0, 16)
      && verify(null, list, createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' }), Buffer.from(s.value, 'base64'))
  } catch { /* Not signed. */ }
  if (!signed) throw wrong('signature')
  const feed = FEED.safeParse(JSON.parse(list.toString('utf8')))
  if (!feed.success || feed.data.control.version !== release.parts) throw wrong('content')
  return feed.data
}

const WINDOWS = 'windows-x86_64'
const PROJECT = 'https://github.com/Niko1221/Strata/releases/download/'
/** Where a package is, and its plain name. The general engine can come from an earlier release of the project, and the signed list says which. */
export function placeOf(release: Release, p: Package): { name: string; url: string } | null {
  const web = p.url.startsWith(PROJECT), name = web ? p.url.slice(PROJECT.length).replace(/^v[\d.]+\//, '') : p.url
  return /^[\w-][\w.-]*$/.test(name) ? { name, url: web ? p.url : release.files + p.url } : null
}
/** The number of the engine that a model runs with. */
export const engineVersion = (release: Release, kind: Engine, backend?: string | null): string => (kind === 'strata' && release.general[backend ?? 'hip']) || release.parts
/** Strata's own program without an engine. It can look at model files. */
export function controlOf(release: Release, feed: Feed): Package {
  const p = feed.control.packages.find((x) => x.platform === WINDOWS && !!placeOf(release, x))
  if (!p) throw new Error(`Strata ${release.version} has no program for Windows.`)
  return p
}
/** The control program, and the engine for this kind of model and this card. */
export function pickPackages(release: Release, feed: Feed, kind: Engine, card: { backend: string; variant: string }): { control: Package; engine: Package } {
  const right = (p: Package) => p.platform === WINDOWS && !!placeOf(release, p), fits = (p: Package) => right(p) && p.backend === card.backend && (p.variant ?? '') === card.variant
  const control = feed.control.packages.find(right)
  const engine = kind === 'strata' ? feed.engine?.packages.find((p) => fits(p) && p.version === engineVersion(release, kind, card.backend)) : feed.shape_engines.packages.find((p) => fits(p) && p.shape === kind && p.version === release.parts)
  if (!control || !engine) throw new Error(`Strata ${release.version} has no package for this model and this graphics card.`)
  return { control, engine }
}
