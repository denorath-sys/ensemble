import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { capture, killTree, spawnCli, type Output } from './process'
import type { SignIn } from './types'

const windows = process.platform === 'win32'

interface CliInfo {
  command: string
  /** The provider's official installer. */
  install: string
  installWindows?: string
  /** Extra places the installer may put it, from the home folder. */
  dirs?: string[]
}

/** Finds, installs and signs in to one command line program. */
export class Cli {
  private readonly info: CliInfo
  private readonly override: string | undefined

  constructor(info: CliInfo, override?: string) {
    this.info = info
    this.override = override
  }

  /** Apps opened from the Dock get a short PATH, so the usual install places are checked too. */
  find(): string | null {
    if (this.override) return this.override
    const home = homedir()
    const dirs = [
      ...(this.info.dirs ?? []).map((dir) => join(home, dir)),
      join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin',
      ...(process.env.PATH ?? '').split(delimiter)
    ]
    for (const dir of dirs) {
      if (!isAbsolute(dir)) continue
      const file = join(dir, windows ? `${this.info.command}.exe` : this.info.command)
      try { accessSync(file, constants.X_OK); return file } catch { /* keep looking */ }
    }
    return null
  }

  require(): string {
    const file = this.find()
    if (!file) throw new Error(`${this.info.command} is not installed`)
    return file
  }

  /** Null when it is not installed. */
  async capture(args: string[]): Promise<Output | null> {
    const file = this.find()
    return file ? capture(file, args, 15_000) : null
  }

  async version(): Promise<string | null> {
    const result = await this.capture(['--version'])
    return result?.code === 0 ? (/\d+\.\d+[^\s)]*/.exec(result.stdout)?.[0] ?? null) : null
  }

  async install(): Promise<void> {
    if (windows && !this.info.installWindows) throw new Error('No installer for Windows')
    // With ~/.local/bin on PATH, the installers leave the user's shell settings alone.
    const result = windows
      ? await capture('powershell.exe', ['-NoProfile', '-Command', this.info.installWindows!], 600_000)
      : await capture('/bin/bash', ['-c', `set -o pipefail; export PATH="$HOME/.local/bin:$PATH"; ${this.info.install}`], 600_000)
    if (result.code !== 0 || !this.find()) {
      throw new Error(`The ${this.info.command} installer failed (${result.code}): ${result.stderr.slice(-500)}`)
    }
  }

  /** Runs the CLI's own sign-in command, which opens the provider's page in the browser. */
  signIn(args: string[]): SignIn {
    const child = spawnCli(this.require(), args)
    let seen = ''
    let gotUrl: (url: string | null) => void
    const url = new Promise<string | null>((resolve) => { gotUrl = resolve })
    const read = (chunk: string) => {
      seen = (seen + chunk).slice(-8000)
      const match = /https:\/\/\S+(?=\s)/.exec(seen)
      if (match) gotUrl(match[0])
    }
    child.stdout.setEncoding('utf8').on('data', read)
    child.stderr.setEncoding('utf8').on('data', read)
    const done = new Promise<void>((resolve) => {
      const end = () => { gotUrl(null); resolve() }
      child.once('close', end)
      child.once('error', end)
    })
    return { url, done, cancel: () => killTree(child) }
  }
}
