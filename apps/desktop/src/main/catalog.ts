import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AcpAdapter, catalogPreset, installAgent, NeedsProgram, readRegistry, REGISTRY_URL, type AgentAdapter, type CatalogEntry } from '@ensemble/adapters'
import { UserError } from '@ensemble/core'
import type { CatalogView } from '../api'

/** The ACP registry, and the agents the user installed from it. */
export class Catalog {
  private readonly dir: string
  private readonly url: string
  private readonly testing: boolean
  private readonly isTaken: (id: string) => boolean
  private readonly onInstalled: (adapter: AgentAdapter) => void
  private readonly installing = new Set<string>()
  private entries: CatalogEntry[] | null = null
  private fetchedAt: number | null = null

  constructor(options: { dataDir: string; url?: string; isTaken: (id: string) => boolean; onInstalled: (adapter: AgentAdapter) => void }) {
    this.dir = options.dataDir
    this.url = options.url ?? REGISTRY_URL
    this.testing = options.url !== undefined
    this.isTaken = options.isTaken
    this.onInstalled = options.onInstalled
  }

  get agentsDir(): string { return join(this.dir, 'agents') }

  /** Asks the registry again when `refresh` is set or nothing is known yet. Without internet, the last list is used. */
  async list(refresh = false): Promise<CatalogView> {
    let offline = false
    if (refresh || !this.entries) {
      try {
        await this.fetch()
      } catch (error) {
        console.error('Registry could not be read', error)
        offline = true
        this.loadCache()
      }
    }
    return {
      entries: (this.entries ?? []).map((e) => ({ ...e, installed: this.isTaken(e.id), installing: this.installing.has(e.id) })),
      fetchedAt: this.fetchedAt,
      offline
    }
  }

  async install(id: string): Promise<void> {
    const entry = (await this.list()).entries.find((e) => e.id === id)
    if (!entry) throw new UserError('This agent is no longer in the catalogue.')
    if (entry.installed) throw new UserError(`${entry.name} is already installed.`)
    if (entry.verdict === 'not_allowed' || entry.verdict === 'built_in') throw new UserError(entry.reason ?? 'This agent cannot be added.')
    if (this.installing.has(id)) return
    this.installing.add(id)
    try {
      const agent = await installAgent(this.agentsDir, entry)
      this.onInstalled(new AcpAdapter(catalogPreset(agent)))
    } catch (error) {
      console.error('Install from the catalogue failed', error)
      if (error instanceof NeedsProgram) throw new UserError(`${entry.name} needs ${error.program} first. Get it from ${error.url}, then try again.`)
      throw new UserError(`${entry.name} could not be installed. ${error instanceof Error ? error.message : ''}`.trim())
    } finally {
      this.installing.delete(id)
    }
  }

  private async fetch(): Promise<void> {
    const response = await fetch(this.url, { signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error(`Registry answered ${response.status}`)
    const text = await response.text()
    const entries = readRegistry(JSON.parse(text), undefined, this.testing)
    if (entries.length === 0) throw new Error('The registry is empty')
    this.entries = entries
    this.fetchedAt = Date.now()
    writeFileSync(this.cacheFile, JSON.stringify({ fetchedAt: this.fetchedAt, registry: JSON.parse(text) }))
  }

  private loadCache(): void {
    if (this.entries || !existsSync(this.cacheFile)) return
    try {
      const cache = JSON.parse(readFileSync(this.cacheFile, 'utf8')) as { fetchedAt: number; registry: unknown }
      this.entries = readRegistry(cache.registry, undefined, this.testing)
      this.fetchedAt = cache.fetchedAt
    } catch { /* Nothing known then. */ }
  }

  private get cacheFile(): string { return join(this.dir, 'registry.json') }
}
