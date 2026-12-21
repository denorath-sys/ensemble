import { join } from 'node:path'
import { AcpAdapter, ANTIGRAVITY, catalogPreset, OPENCODE } from './acp'
import { installedAgents } from './catalog'
import { ClaudeCodeAdapter } from './claude-code'
import { CodexAdapter } from './codex'
import type { AgentAdapter } from './types'

export * from './types'
export { AcpAdapter, ANTIGRAVITY, catalogPreset, OPENCODE, ClaudeCodeAdapter, CodexAdapter }
export { capture } from './process'
export { findProgram, installAgent, installedAgents, NeedsProgram, readRegistry, REGISTRY_URL, type CatalogEntry, type InstalledAgent, type Verdict } from './catalog'

/** Every agent Ensemble knows. `fakes` is a folder of stand-in programs for tests. */
export function createAdapters(fakes?: string): AgentAdapter[] {
  const fake = (name: string) => (fakes ? join(fakes, `fake-${name}.mjs`) : undefined)
  return [
    new ClaudeCodeAdapter(fake('claude')),
    new CodexAdapter(fake('codex')),
    new AcpAdapter(ANTIGRAVITY, fake('agy')),
    new AcpAdapter(OPENCODE, fake('opencode'))
  ]
}

/** Agents the user added from the catalogue, from the folder they were installed in. */
export function catalogAdapters(root: string, taken: string[]): AgentAdapter[] {
  return installedAgents(root)
    .filter((a) => a.entry.verdict !== 'not_allowed' && a.entry.verdict !== 'built_in' && !taken.includes(a.entry.id))
    .map((a) => new AcpAdapter(catalogPreset(a)))
}
