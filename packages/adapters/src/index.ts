import { join } from 'node:path'
import { AcpAdapter, ANTIGRAVITY, OPENCODE } from './acp'
import { ClaudeCodeAdapter } from './claude-code'
import { CodexAdapter } from './codex'
import type { AgentAdapter } from './types'

export * from './types'
export { AcpAdapter, ANTIGRAVITY, OPENCODE, ClaudeCodeAdapter, CodexAdapter }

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
