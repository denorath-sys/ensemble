import { join } from 'node:path'
import { AcpAdapter, ANTIGRAVITY, catalogPreset, OPENCODE } from './acp'
import { installedAgents } from './catalog'
import { ClaudeCodeAdapter } from './claude-code'
import { CodexAdapter } from './codex'
import { LocalAdapter } from './local'
import type { AgentAdapter } from './types'

export * from './types'
export { AcpAdapter, ANTIGRAVITY, catalogPreset, OPENCODE, ClaudeCodeAdapter, CodexAdapter, LocalAdapter }
export { capture } from './process'
export { findProgram, installAgent, installedAgents, NeedsProgram, readRegistry, REGISTRY_URL, type CatalogEntry, type InstalledAgent, type Verdict } from './catalog'

/** Every agent Ensemble knows. `fakes` is a folder of stand-in programs for tests. */
export function createAdapters(fakes?: string): AgentAdapter[] {
  const fake = (name: string) => (fakes ? join(fakes, `fake-${name}.mjs`) : undefined)
  return [
    new ClaudeCodeAdapter(fake('claude')),
    new CodexAdapter(fake('codex')),
    new AcpAdapter(ANTIGRAVITY, fake('agy')),
    new AcpAdapter(OPENCODE, fake('opencode')),
    // Tests never look at the real LM Studio or Ollama on this computer. Nothing answers on port 9.
    new LocalAdapter(fakes ? {
      binary: fake('opencode'), lms: fake('lms'),
      places: () => ({ lmStudio: process.env.FAKE_LM_STUDIO ?? 'http://127.0.0.1:9', ollama: process.env.FAKE_OLLAMA ?? 'http://127.0.0.1:9' })
    } : {})
  ]
}

/** Agents the user added from the catalogue, from the folder they were installed in. */
export function catalogAdapters(root: string, taken: string[]): AgentAdapter[] {
  return installedAgents(root)
    .filter((a) => a.entry.verdict !== 'not_allowed' && a.entry.verdict !== 'built_in' && !taken.includes(a.entry.id))
    .map((a) => new AcpAdapter(catalogPreset(a)))
}
