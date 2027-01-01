import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

export interface Cipher {
  encrypt(text: string): Promise<Buffer>
  /** renew is true when Windows changed its key and the value should be saved again. */
  decrypt(data: Buffer): Promise<{ text: string; renew: boolean }>
}

/** Keeps secrets encrypted in their own file, outside the database, so a copied database never contains them. */
export class Vault {
  private entries: Record<string, string>

  constructor(private file: string, private cipher: Cipher) {
    this.entries = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  }

  has(id: string): boolean { return id in this.entries }

  async set(id: string, secret: string): Promise<void> {
    const encrypted = (await this.cipher.encrypt(secret)).toString('base64')
    this.entries[id] = encrypted
    this.write()
  }

  async get(id: string): Promise<string | null> {
    const entry = this.entries[id]
    if (!entry) return null
    let plain: { text: string; renew: boolean }
    try {
      plain = await this.cipher.decrypt(Buffer.from(entry, 'base64'))
    } catch {
      throw new Error('Windows could not unlock a saved key. This happens if the data was copied from another device or user. Please enter the key again.')
    }
    if (plain.renew && this.entries[id] === entry) await this.set(id, plain.text)
    return plain.text
  }

  remove(id: string): void {
    if (!(id in this.entries)) return
    delete this.entries[id]
    this.write()
  }

  private write(): void {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.entries), { mode: 0o600 })
    renameSync(`${this.file}.tmp`, this.file)
  }
}
