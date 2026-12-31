import { createHash, createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'

/** A version of Strata that was tested with Zorqel. Nothing else is ever installed. */
export interface Release { version: string; /** Number of its control program and engine. */ parts: string; files: string; feedHash: string; /** The project's public key for its list of packages (Ed25519). */ key: string; /** Bytes to download for each kind of card, to show before. The signed list decides what is taken. */ sizes: Record<string, number> }
/** Newest first. Read from the release on GitHub on 2026-12-31. See docs/DECISIONS.md, D41 and D42. */
export const RELEASES: Release[] = [
  { version: '0.2.47', parts: '0.1.99', files: 'https://github.com/Niko1221/Strata/releases/download/v0.2.47/', feedHash: '27646acfcf9501923d771058ba9459765a9a416aa50b95b44634a8e237fc14a6', key: 'KjnXZB0T1r3dmBNot8h+c4rTicRtllg1LH9fUlTw4ZY=', sizes: { hip: 926_453_438, cuda12: 1_266_496_390, cuda13: 766_528_220 } }
]

const PACKAGE = z.object({ platform: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().positive(), installed_bytes: z.number().int().positive(), url: z.string(), version: z.string().optional(), backend: z.string().optional(), shape: z.string().optional(), variant: z.string().optional() })
export type Package = z.infer<typeof PACKAGE>
const FEED = z.object({ control: z.object({ version: z.string(), packages: z.array(PACKAGE) }), shape_engines: z.object({ packages: z.array(PACKAGE) }) })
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
/** The two packages this PC needs. Their names come from the signed list, and must be plain names of files. */
export function pickPackages(release: Release, feed: Feed, card: { backend: string; variant: string }): { control: Package; engine: Package } {
  const plain = (p: Package) => /^[\w-][\w.-]*$/.test(p.url)
  const control = feed.control.packages.find((p) => p.platform === WINDOWS && plain(p))
  const engine = feed.shape_engines.packages.find((p) => p.platform === WINDOWS && p.shape === 'q4_lite' && p.version === release.parts && p.backend === card.backend && (p.variant ?? '') === card.variant && plain(p))
  if (!control || !engine) throw new Error(`Strata ${release.version} has no package for this graphics card.`)
  return { control, engine }
}
