import type { AddAgentInput } from '@ensemble/core/types'

/** Strongest first at leading a team and writing code. */
const ORDER = ['claude-code', 'codex', 'antigravity']

/** A team from what is connected. Work goes to different plans where possible, so none drains first. */
export function suggestTeam(connected: string[]): Omit<AddAgentInput, 'projectId'>[] {
  const strong = ORDER.filter((id) => connected.includes(id))
  const local = connected.includes('local')
  // Free models may keep the project to learn from, so they are only suggested when there is nothing else.
  const pool = strong.length > 0 ? strong : ['local', 'opencode'].filter((id) => connected.includes(id)).slice(0, 1)
  const lead = pool[0]
  if (!lead) return []
  return [
    { adapter: lead, role: 'Manager', manager: true },
    { adapter: pool.includes('codex') ? 'codex' : lead, role: 'Coder' },
    { adapter: pool.includes('antigravity') ? 'antigravity' : lead, role: 'Designer' },
    // Models that fit on a home computer are good at texts, and save the plans of the others.
    ...(local && lead !== 'local' ? [{ adapter: 'local', role: 'Writer' }] : [])
  ]
}
