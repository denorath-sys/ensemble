import type { AgentSetup } from '../../api'
import { api, messageOf } from './api'

const clock = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })

/** One agent's setup. Signing in always happens on the provider's own page. */
export function SetupCard({ setup, onError }: { setup: AgentSetup; onError: (message: string) => void }) {
  const run = (work: () => Promise<void>) => work().catch((e) => onError(messageOf(e)))
  const { id, name, busy } = setup

  return (
    <article className="setup" aria-label={`${name} setup`}>
      <div className="setup-head">
        <span className="name"><span className="mark" aria-hidden="true">{name.charAt(0)}</span>{name}</span>
        {setup.signedIn && !busy && <span className="ready">✓ Connected</span>}
      </div>

      {busy === 'installing' && <p role="status">Installing {name}. This can take a few minutes.</p>}
      {busy === 'signing_in' && (
        <>
          <p role="status">Finish signing in on the page that opened in your browser.</p>
          <div className="row">
            <button onClick={() => run(() => api.reopenSignIn(id))}>Open the page again</button>
            <button onClick={() => run(() => api.cancelSignIn(id))}>Cancel</button>
          </div>
        </>
      )}

      {!busy && !setup.installed && (
        <>
          {setup.note && <p className="hint">{setup.note}</p>}
          <p>{name} is not on this computer yet. Ensemble runs its official installer.</p>
          <div className="row"><button className="primary" onClick={() => run(() => api.installAgent(id))}>Set up {name}</button></div>
        </>
      )}
      {!busy && setup.installed && !setup.signedIn && (
        <>
          {setup.note && <p className="hint">{setup.note}</p>}
          <p>{name} opens its own sign-in page. Ensemble never sees your password.</p>
          <div className="row"><button className="primary" onClick={() => run(() => api.signIn(id))}>Connect {name}</button></div>
        </>
      )}
      {!busy && setup.signedIn && (
        <p className={setup.billing === 'per_use' ? 'error' : 'hint'}>
          {setup.billing === 'per_use' ? `${name} is set up with an API key or cloud account. This bills per use.`
            : setup.billing === 'free' ? setup.note : 'Uses your own plan.'}
        </p>
      )}
      {!busy && setup.usage.map((u) => (
        <label className="usage" key={u.name}>
          <span className="between">
            <span>{u.name}</span>
            <span className="hint">{Math.round(u.usedPercent)}% used{u.resetsAt ? `, resets ${clock.format(u.resetsAt * 1000)}` : ''}</span>
          </span>
          <progress max={100} value={u.usedPercent} />
        </label>
      ))}
      {setup.problem && !busy && <p className="error" role="alert">{setup.problem}</p>}
    </article>
  )
}
