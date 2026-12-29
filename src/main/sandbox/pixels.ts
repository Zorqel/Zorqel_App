import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'

export interface Look { width: number; height: number; /** Stops counting at 64. */ colours: number; hash: string }

/** Reads a PNG just far enough to tell an empty or frozen picture from a real one. Null when it is no picture this can read. */
export function lookAt(png: Buffer): Look | null {
  try {
    if (png.readUInt32BE(0) !== 0x89504e47) return null
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20), depth = png[24], kind = png[25], parts: Buffer[] = []
    if (depth !== 8 || (kind !== 2 && kind !== 6) || png[28] !== 0 || width * height > 40_000_000) return null
    for (let at = 8; at < png.length;) { const size = png.readUInt32BE(at); if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + size)); at += size + 12 }
    const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: 170_000_000 }), step = kind === 6 ? 4 : 3, row = width * step, seen = new Set<number>(), hash = createHash('sha256')
    let above = Buffer.alloc(row)
    for (let y = 0; y < height; y++) {
      const from = y * (row + 1), filter = raw[from]!, line = Buffer.from(raw.subarray(from + 1, from + 1 + row))
      for (let x = 0; x < row; x++) {
        const a = x >= step ? line[x - step]! : 0, b = above[x]!, c = x >= step ? above[x - step]! : 0
        if (filter === 1) line[x]! += a
        else if (filter === 2) line[x]! += b
        else if (filter === 3) line[x]! += (a + b) >> 1
        else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); line[x]! += pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
      }
      if (seen.size < 64) for (let x = 0; x < row && seen.size < 64; x += step) seen.add(line.readUIntBE(x, 3))
      hash.update(line)
      above = line
    }
    return { width, height, colours: seen.size, hash: hash.digest('hex') }
  } catch { return null }
}
