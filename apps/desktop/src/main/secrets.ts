import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Secrets } from '@ensemble/core'
import { safeStorage } from 'electron'

/**
 * Keys for paid tools. Each is encrypted with a key that the OS keeps in its own store
 * (the Keychain on macOS), so the file alone never shows a key.
 */
export class KeychainSecrets implements Secrets {
  private readonly file: string

  constructor(file: string) {
    this.file = file
  }

  /**
   * On Linux without a keyring Electron would only obscure the text, which is not safe.
   * Every Mac has a Keychain. Asking would open it, and macOS may then ask the user to allow it,
   * so it is only opened when a key is really saved or read.
   */
  available(): boolean {
    if (process.platform === 'darwin') return true
    if (!safeStorage.isEncryptionAvailable()) return false
    return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'
  }

  get(name: string): string | null {
    const stored = this.read()[name]
    if (!stored || !this.available()) return null
    try {
      return safeStorage.decryptString(Buffer.from(stored, 'base64'))
    } catch {
      return null // Saved on another computer or by another user.
    }
  }

  set(name: string, value: string): void {
    if (!this.available()) throw new Error('No safe store for keys')
    this.write({ ...this.read(), [name]: safeStorage.encryptString(value).toString('base64') })
  }

  remove(name: string): void {
    const all = this.read()
    delete all[name]
    this.write(all)
  }

  private read(): Record<string, string> {
    if (!existsSync(this.file)) return {}
    try { return JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, string> } catch { return {} }
  }

  private write(all: Record<string, string>): void {
    const temp = `${this.file}.new`
    writeFileSync(temp, JSON.stringify(all), { mode: 0o600 })
    renameSync(temp, this.file)
  }
}
