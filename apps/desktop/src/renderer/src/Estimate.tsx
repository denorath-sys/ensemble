import type { ConnectorView, Estimate as Learned } from '@ensemble/core/types'
import type { AgentSetup } from '../../api'

interface Props {
  /** The agent programs that may work on the request. */
  adapters: string[]
  setups: AgentSetup[]
  estimates: Record<string, Learned>
  connectors: ConnectorView[]
  /** A request to the manager becomes several tasks. */
  forTeam: boolean
}

const number = new Intl.NumberFormat()

/** What a request may use, from what earlier tasks used. Only what the providers report counts. */
export function Estimate({ adapters, setups, estimates, connectors, forTeam }: Props) {
  const paid = connectors.filter((c) => c.way)
  if (adapters.length === 0) return null
  return (
    <details className="estimate">
      <summary>What this may use</summary>
      <ul>
        {adapters.map((id) => {
          const setup = setups.find((s) => s.id === id)
          return <li key={id}><strong>{setup?.name ?? id}</strong>: {describe(setup, estimates[id])}</li>
        })}
        {paid.map((c) => (
          <li key={c.id} className="warn">
            <strong>{c.name}</strong>: bills per use. {c.ask ? 'Each use waits for your OK.' : 'Agents use it without asking.'}
          </li>
        ))}
      </ul>
      <p className="hint">
        Learned from your earlier tasks, so it is a rough guide.{forTeam ? ' The manager splits a request into several tasks.' : ''}
      </p>
    </details>
  )
}

function describe(setup: AgentSetup | undefined, learned: Learned | undefined): string {
  if (setup?.billing === 'per_use') return 'bills per use, with the key it is set up with.'
  if (setup?.billing === 'free') return 'free models, no plan is used.'
  if (setup?.billing === 'local') return 'runs on this computer, no plan is used.'
  const parts: string[] = []
  for (const limit of setup?.usage ?? []) {
    const per = learned?.perTask.find((p) => p.name === limit.name)
    let text = `${limit.name} ${Math.round(limit.usedPercent)}% used`
    if (per && per.percent > 0) {
      const left = Math.floor((100 - limit.usedPercent) / per.percent)
      text += `; a task has taken about ${round(per.percent)}%, so roughly ${left} more ${left === 1 ? 'task fits' : 'tasks fit'}`
    }
    parts.push(text)
  }
  if (learned?.tokens) parts.push(`a task has used about ${number.format(Math.round(learned.tokens / 1000) * 1000)} tokens`)
  if (parts.length === 0) {
    return learned && learned.tasks > 0
      ? 'it does not say how much of the plan is left. Ensemble warns when the limit is near.'
      : 'no estimate yet. Ensemble learns it from the first tasks.'
  }
  if (!learned || learned.tasks === 0) parts.push('no estimate per task yet')
  return `${parts.join('; ')}.`
}

const round = (n: number) => (n < 1 ? Math.round(n * 10) / 10 : Math.round(n))
