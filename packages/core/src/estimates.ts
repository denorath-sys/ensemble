import type { DatabaseSync } from 'node:sqlite'
import type { AgentAdapter } from '@ensemble/adapters/types'
import type { Estimate } from './types'

/** Enough to say something, few enough to follow changes in how the user works. */
const SAMPLE = 12

interface Reading { session_id: string; limit_name: string; used_percent: number; resets_at: number | null; created_at: number }
interface Span { id: string; adapter: string; started_at: number; ended_at: number | null }

/**
 * Learns how much of a plan one task takes, from what the provider reports before and after it.
 * Only what the providers say is used; nothing is guessed from token prices.
 */
export class Estimates {
  private readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  /** Reads the plan's use. Failures only mean one sample less. */
  async read(adapter: AgentAdapter, sessionId: string): Promise<void> {
    if (!adapter.usage) return
    try {
      const limits = await adapter.usage()
      const insert = this.db.prepare('INSERT INTO usage_samples (adapter, session_id, limit_name, used_percent, resets_at, created_at) VALUES (?,?,?,?,?,?)')
      for (const limit of limits) insert.run(adapter.id, sessionId, limit.name, limit.usedPercent, limit.resetsAt, Date.now())
    } catch { /* The app may be closing. */ }
  }

  all(): Record<string, Estimate> {
    const spans = this.db.prepare(`SELECT s.id, a.adapter, s.started_at, s.ended_at FROM sessions s JOIN agents a ON a.id = s.agent_id
                                   WHERE s.status = 'finished' ORDER BY s.started_at DESC`).all() as unknown as Span[]
    const readings = this.db.prepare('SELECT session_id, limit_name, used_percent, resets_at, created_at FROM usage_samples WHERE limit_name IS NOT NULL ORDER BY created_at, id')
      .all() as unknown as Reading[]
    const tokens = this.db.prepare(`SELECT adapter, input_tokens + output_tokens AS used FROM usage_samples
                                    WHERE input_tokens IS NOT NULL AND output_tokens IS NOT NULL ORDER BY created_at DESC`).all() as unknown as { adapter: string; used: number }[]
    const bySession = Map.groupBy(readings, (r) => r.session_id)
    const result: Record<string, Estimate> = {}
    for (const [adapter, mine] of Map.groupBy(spans, (s) => s.adapter)) {
      // While two agents of the same kind work, neither one's share can be told apart.
      const alone = mine.filter((s) => !mine.some((o) => o !== s && overlap(s, o)))
      const perLimit = new Map<string, number[]>()
      let tasks = 0
      for (const span of alone) {
        const deltas = changes(bySession.get(span.id) ?? [])
        if (deltas.size === 0) continue
        if (++tasks > SAMPLE) break
        for (const [name, delta] of deltas) perLimit.set(name, [...(perLimit.get(name) ?? []), delta])
      }
      const used = tokens.filter((t) => t.adapter === adapter).slice(0, SAMPLE).map((t) => t.used)
      result[adapter] = {
        tasks: Math.min(tasks, SAMPLE),
        perTask: [...perLimit].map(([name, deltas]) => ({ name, percent: median(deltas) })),
        tokens: used.length ? median(used) : null
      }
    }
    return result
  }
}

/** How much each limit grew during one session. A limit that was reset meanwhile tells nothing. */
function changes(readings: Reading[]): Map<string, number> {
  const found = new Map<string, number>()
  for (const [name, list] of Map.groupBy(readings, (r) => r.limit_name)) {
    const first = list[0]!
    const last = list.at(-1)!
    if (first === last || first.resets_at !== last.resets_at) continue
    const delta = last.used_percent - first.used_percent
    if (delta >= 0) found.set(name, delta)
  }
  return found
}

const overlap = (a: Span, b: Span) => a.started_at < (b.ended_at ?? Infinity) && b.started_at < (a.ended_at ?? Infinity)

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}
