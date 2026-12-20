import type { AddAgentInput } from '@ensemble/core/types'

/** Strongest first at leading a team and writing code. OpenCode runs small free models unless it is set up otherwise. */
const ORDER = ['claude-code', 'codex', 'antigravity', 'opencode']

/** A team from what is connected. Work goes to different plans where possible, so none drains first. */
export function suggestTeam(connected: string[]): Omit<AddAgentInput, 'projectId'>[] {
  const usable = ORDER.filter((id) => connected.includes(id))
  // Free models may keep the project to learn from, so they are only suggested when there is nothing else.
  const pool = usable.length > 1 ? usable.filter((id) => id !== 'opencode') : usable
  const lead = pool[0]
  if (!lead) return []
  return [
    { adapter: lead, role: 'Manager', manager: true },
    { adapter: pool.includes('codex') ? 'codex' : lead, role: 'Coder' },
    { adapter: pool.includes('antigravity') ? 'antigravity' : lead, role: 'Designer' }
  ]
}
