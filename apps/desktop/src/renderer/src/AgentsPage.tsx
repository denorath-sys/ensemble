import type { AgentSetup } from '../../api'
import { Catalog } from './Catalog'
import { Connectors } from './Connectors'
import { SetupCard } from './SetupCard'

export type AgentsTab = 'connected' | 'catalogue' | 'paid'

const TABS: [AgentsTab, string][] = [['connected', 'Your agents'], ['catalogue', 'Catalogue'], ['paid', 'Paid tools']]

/** The AI apps Ensemble can work with, more from the public catalogue, and tools that bill per use. */
export function AgentsPage({ tab, onTab, setups, onError }: {
  tab: AgentsTab
  onTab: (tab: AgentsTab) => void
  setups: AgentSetup[] | null
  onError: (message: string) => void
}) {
  const ready = setups?.filter((s) => s.installed && s.signedIn) ?? []
  const others = setups?.filter((s) => !ready.includes(s)) ?? []
  return (
    <section className="page">
      <div className="col">
        <h1>Agents</h1>
        <div className="tabs" role="tablist">
          {TABS.map(([id, label]) => (
            <button key={id} className="tab" role="tab" aria-selected={tab === id} onClick={() => onTab(id)}>{label}</button>
          ))}
        </div>
        {tab === 'connected' && (
          <>
            <p className="hint">Ensemble runs each agent’s own app with your own plan. Signing in always happens on the provider’s page.</p>
            {!setups && <p role="status">Checking…</p>}
            {ready.length > 0 && <h2>Connected</h2>}
            <div className="setups">{ready.map((s) => <SetupCard key={s.id} setup={s} onError={onError} />)}</div>
            {others.length > 0 && <h2>Not connected yet</h2>}
            <div className="setups">{others.map((s) => <SetupCard key={s.id} setup={s} onError={onError} />)}</div>
          </>
        )}
        {tab === 'catalogue' && <Catalog onError={onError} />}
        {tab === 'paid' && <Connectors onError={onError} />}
      </div>
    </section>
  )
}
