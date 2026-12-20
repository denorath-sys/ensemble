import type { TaskStatus } from './types'

/** What decides when a task may run. */
export interface Step {
  id: string
  parentId: string | null
  needs: string[]
  status: TaskStatus
  /** It stopped, and only the user can say how it goes on. */
  halted: boolean
}

/** The order of the tasks in one project. Only looks, never changes anything. */
export class Order<T extends Step> {
  private readonly steps: Map<string, T>

  constructor(steps: T[]) {
    this.steps = new Map(steps.map((s) => [s.id, s]))
  }

  /** The tasks that came out of this one, directly or through others. */
  below(id: string): T[] {
    const children = [...this.steps.values()].filter((s) => s.parentId === id)
    return children.flatMap((c) => [c, ...this.below(c.id)])
  }

  /** The user's request that a task belongs to. */
  requestOf(step: T): string {
    const parent = step.parentId ? this.steps.get(step.parentId) : undefined
    return parent ? this.requestOf(parent) : step.id
  }

  /** What a waiting task still waits for. */
  missing(step: T): T | null {
    const parent = step.parentId ? this.steps.get(step.parentId) : undefined
    if (parent && !GAVE_IT_AWAY.includes(parent.status)) return parent
    return this.needed(step).find((s) => s.status !== 'done') ?? null
  }

  /** Whether a task is going on, or can still start or go on without being handed out again. */
  canMove(step: T): boolean {
    if (step.status === 'in_progress' || step.status === 'in_review') return true
    if (step.status === 'blocked') return step.halted
    if (step.status !== 'todo') return false
    const parent = step.parentId ? this.steps.get(step.parentId) : undefined
    const open = [...(parent && !GAVE_IT_AWAY.includes(parent.status) ? [parent] : []), ...this.needed(step).filter((s) => s.status !== 'done')]
    return open.every((s) => this.canMove(s))
  }

  private needed(step: T): T[] {
    return step.needs.flatMap((id) => this.steps.get(id) ?? [])
  }
}

/** The task's own work is over, so what it handed on may start. */
const GAVE_IT_AWAY: readonly TaskStatus[] = ['done', 'in_review']
