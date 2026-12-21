import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, readdirSync, readFileSync } from 'node:fs'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { isObject, list, object, text, type Json } from './json'
import { capture } from './process'

// The public list of agents that speak ACP: https://agentclientprotocol.com/get-started/registry
// Format checked against agent.schema.json on 2026-12-21.

export const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'

export type Verdict = 'tested' | 'should_work' | 'not_allowed' | 'built_in'

export interface CatalogEntry {
  id: string
  name: string
  version: string
  description: string
  /** Who made it, without e-mail addresses. */
  makers: string
  license: string | null
  website: string | null
  verdict: Verdict
  /** Why it is not allowed, or where it already is. */
  reason: string | null
  /** Null when there is nothing for this computer. */
  install: Install | null
}

export type Install =
  | { kind: 'download'; url: string; sha256: string | null; cmd: string; args: string[]; env: Record<string, string> }
  | PackageInstall

interface PackageInstall { kind: 'npm' | 'uv'; package: string; args: string[]; env: Record<string, string> }

/** An agent from the catalogue, ready to run. Saved next to it as agent.json. */
export interface InstalledAgent {
  entry: CatalogEntry
  /** The program to start, and what goes before the agent's own arguments. */
  file: string
  args: string[]
  env: Record<string, string>
  /** Its own home folder: its settings and sign-in stay apart from the user's other programs. */
  home: string
}

/** Ensemble has its own adapter for these, which gives more control than the ACP wrapper. */
const BUILT_IN: Record<string, string> = {
  'claude-acp': 'Claude Code', 'codex-acp': 'Codex', 'antigravity-acp': 'Antigravity', opencode: 'OpenCode', 'opencode-v2': 'OpenCode'
}

/** Ensemble runs only programs from the maker of the agent or model, under their terms. */
const NOT_ALLOWED: Record<string, string> = {
  'amp-acp': 'Made by someone else than the makers of Amp. Ensemble only runs a maker’s own program.',
  'pi-acp': 'Made by someone else than the makers of pi. Ensemble only runs a maker’s own program.',
  'glm-acp-agent': 'Made by someone else than Z.ai, and Z.ai allows its GLM plan only in the tools it lists.'
}

/** Ensemble ran a real task with these. */
const TESTED = new Set<string>()

export function platformKey(platform = process.platform, arch = process.arch): string | null {
  const os = { darwin: 'darwin', linux: 'linux', win32: 'windows' }[platform as string]
  const cpu = { arm64: 'aarch64', x64: 'x86_64' }[arch as string]
  return os && cpu ? `${os}-${cpu}` : null
}

/** Reads the registry. Entries that do not fit the format are left out. */
export function readRegistry(data: unknown, platform = platformKey(), testing = false): CatalogEntry[] {
  const https = (url: string | null) => httpsOrNull(url) ?? (testing && url?.startsWith('http://127.0.0.1:') ? url : null)
  return list(object(data).agents).flatMap((agent) => {
    const id = text(agent.id)
    const name = text(agent.name)
    const version = text(agent.version)
    if (!id || !/^[a-z][a-z0-9-]*$/.test(id) || !name || !version) return []
    // Old names of agents that are listed again under a new one.
    if (/\(legacy/i.test(name)) return []
    const builtIn = BUILT_IN[id]
    const notAllowed = NOT_ALLOWED[id]
    return [{
      id, name, version,
      description: text(agent.description) ?? '',
      makers: strings(agent.authors).map((a) => a.replace(/\s*<[^>]*>/, '')).join(', '),
      license: text(agent.license),
      website: httpsOrNull(text(agent.website) ?? text(agent.repository)),
      verdict: builtIn ? 'built_in' : notAllowed ? 'not_allowed' : TESTED.has(id) ? 'tested' : 'should_work',
      reason: builtIn ? `Already in Ensemble as ${builtIn}.` : (notAllowed ?? null),
      install: platform ? installFor(object(agent.distribution), platform, https) : null
    } satisfies CatalogEntry]
  })
}

function installFor(distribution: Json, platform: string, https: (url: string | null) => string | null): Install | null {
  const target = object(object(distribution.binary)[platform])
  const url = https(text(target.archive))
  const cmd = text(target.cmd)
  if (url && cmd) return { kind: 'download', url, sha256: text(target.sha256), cmd, args: strings(target.args), env: env(target.env) }
  for (const kind of ['npm', 'uv'] as const) {
    const found = object(distribution[kind === 'npm' ? 'npx' : 'uvx'])
    const pkg = text(found.package)
    // A package name, not a path or an option.
    if (pkg && /^[@\w][\w@./=-]*$/.test(pkg)) return { kind, package: pkg, args: strings(found.args), env: env(found.env) }
  }
  return null
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])

/** Values that could make the program load other code are not taken. */
function env(value: unknown): Record<string, string> {
  if (!isObject(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([k, v]) => typeof v === 'string' && /^[A-Z][A-Z0-9_]*$/.test(k) && !UNSAFE_ENV.test(k)) as [string, string][])
}
export const UNSAFE_ENV = /^(PATH|HOME|LD_\w*|DYLD_\w*|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|BASH_ENV|ENV|\w*PROXY|SSL_CERT_\w*|NODE_EXTRA_CA_CERTS)$/i

function httpsOrNull(url: string | null): string | null {
  try { return url && new URL(url).protocol === 'https:' ? url : null } catch { return null }
}

/** Where an agent's own programs go. */
export const installDir = (root: string, entry: CatalogEntry) => join(root, entry.id)

/** Installs one agent into its own folder. Nothing outside it is changed. */
export async function installAgent(root: string, entry: CatalogEntry): Promise<InstalledAgent> {
  const { install } = entry
  if (entry.verdict === 'not_allowed' || entry.verdict === 'built_in') throw new Error(entry.reason ?? 'Not allowed')
  if (!install) throw new Error(`${entry.name} has nothing for this computer.`)
  const dir = installDir(root, entry)
  // Installed in place: some installers write their own path into what they install.
  await rm(dir, { recursive: true, force: true })
  await mkdir(join(dir, 'home'), { recursive: true })
  try {
    const run = install.kind === 'download' ? await download(dir, install) : install.kind === 'npm' ? await npm(dir, install) : await uv(dir, install)
    const agent: InstalledAgent = { entry, ...run, env: { ...install.env }, home: join(dir, 'home') }
    await writeFile(join(dir, 'agent.json'), JSON.stringify(agent, null, 2))
    return agent
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}

/** Agents installed earlier. */
export function installedAgents(root: string): InstalledAgent[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true }).flatMap((d) => {
    if (!d.isDirectory()) return []
    try {
      const agent = JSON.parse(readFileSync(join(root, d.name, 'agent.json'), 'utf8')) as InstalledAgent
      return agent.entry?.id === d.name ? [agent] : []
    } catch { return [] }
  })
}

const MAX_DOWNLOAD = 1024 * 1024 * 1024

async function download(dir: string, install: Extract<Install, { kind: 'download' }>): Promise<{ file: string; args: string[] }> {
  const response = await fetch(install.url, { redirect: 'follow', signal: AbortSignal.timeout(15 * 60_000) })
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status})`)
  if (Number(response.headers.get('content-length') ?? 0) > MAX_DOWNLOAD) throw new Error('The download is too large.')
  const name = basename(new URL(install.url).pathname)
  const archive = /\.(tar\.gz|tgz|tar\.bz2|tar\.xz|zip)$/i.test(name)
  const saved = join(dir, archive ? `download-${name}` : basename(install.cmd))
  const hash = createHash('sha256')
  let size = 0
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
  body.on('data', (chunk: Buffer) => {
    hash.update(chunk)
    size += chunk.length
    if (size > MAX_DOWNLOAD) body.destroy(new Error('The download is too large.'))
  })
  await pipeline(body, createWriteStream(saved))
  if (install.sha256 && hash.digest('hex') !== install.sha256.toLowerCase()) throw new Error('The download does not match its checksum.')
  if (archive) {
    const zip = /\.zip$/i.test(name) && process.platform === 'linux'
    // bsdtar, on macOS and Windows, refuses paths that leave the folder. So does unzip.
    const result = zip ? await capture('unzip', ['-q', saved, '-d', dir], 600_000) : await capture('tar', ['-xf', saved, '-C', dir], 600_000)
    if (result.code !== 0) throw new Error(`The download could not be unpacked: ${result.stderr.slice(-300)}`)
    await rm(saved)
  }
  const file = resolve(dir, install.cmd)
  if (!inside(dir, file) || !existsSync(file)) throw new Error('The program was not found in the download.')
  if (process.platform !== 'win32') await chmod(file, 0o755)
  return { file, args: install.args }
}

async function npm(dir: string, install: PackageInstall): Promise<{ file: string; args: string[] }> {
  const npmFile = findProgram(process.platform === 'win32' ? 'npm.cmd' : 'npm')
  const node = findProgram(process.platform === 'win32' ? 'node.exe' : 'node')
  if (!npmFile || !node) throw new NeedsProgram('Node.js', 'https://nodejs.org')
  const result = await capture(npmFile, ['install', '--prefix', dir, '--no-audit', '--no-fund', '--omit=dev', install.package], 900_000,
    { PATH: `${dirname(node)}${delimiter}${process.env.PATH ?? ''}` })
  if (result.code !== 0) throw new Error(`npm could not install ${install.package}: ${result.stderr.slice(-300)}`)
  const name = install.package.replace(/(?!^)@[^/]*$/, '')
  const pkg = object(JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')))
  const bins = typeof pkg.bin === 'string' ? { [name]: pkg.bin } : object(pkg.bin)
  const short = name.split('/').pop()!
  const bin = text(bins[short]) ?? text(Object.values(bins)[0])
  if (!bin) throw new Error(`${install.package} has no program to start.`)
  const script = resolve(dir, 'node_modules', name, bin)
  if (!inside(dir, script)) throw new Error(`${install.package} has no program to start.`)
  return { file: node, args: [script, ...install.args] }
}

async function uv(dir: string, install: PackageInstall): Promise<{ file: string; args: string[] }> {
  const uvFile = findProgram(process.platform === 'win32' ? 'uv.exe' : 'uv')
  if (!uvFile) throw new NeedsProgram('uv', 'https://docs.astral.sh/uv/')
  const bin = join(dir, 'bin')
  const result = await capture(uvFile, ['tool', 'install', install.package], 900_000,
    { UV_TOOL_DIR: join(dir, 'tools'), UV_TOOL_BIN_DIR: bin, UV_NO_MODIFY_PATH: '1' })
  if (result.code !== 0) throw new Error(`uv could not install ${install.package}: ${result.stderr.slice(-300)}`)
  const name = install.package.split(/[=<>~!\s[]/)[0]!
  const file = join(bin, process.platform === 'win32' ? `${name}.exe` : name)
  if (!existsSync(file)) throw new Error(`${install.package} has no program to start.`)
  return { file, args: install.args }
}

/** Installing needs a program that the user has to get first. */
export class NeedsProgram extends Error {
  readonly program: string
  readonly url: string
  constructor(program: string, url: string) {
    super(`Needs ${program}, from ${url}`)
    this.program = program
    this.url = url
  }
}

/** Apps opened from the Dock get a short PATH, so the usual places are checked too. */
export function findProgram(name: string): string | null {
  const dirs = [join(homedir(), '.local', 'bin'), join(homedir(), '.cargo', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH ?? '').split(delimiter)]
  for (const dir of dirs) {
    if (!isAbsolute(dir)) continue
    const file = join(dir, name)
    if (existsSync(file)) return file
  }
  return null
}

const inside = (dir: string, path: string) => { const r = relative(dir, path); return !!r && !r.startsWith('..') && !isAbsolute(r) }
