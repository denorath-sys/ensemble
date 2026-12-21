import type { ConnectorView } from '@ensemble/core/types'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, messageOf, onChange } from './api'

/** Image, audio and video tools with the user's own key. They bill per use. */
export function Connectors({ onError }: { onError: (message: string) => void }) {
  const [list, setList] = useState<ConnectorView[] | null>(null)

  const load = useCallback(async () => {
    try { setList(await api.getConnectors()) } catch (e) { onError(messageOf(e)) }
  }, [onError])
  useEffect(() => {
    void load()
    return onChange((what) => { if (what === 'connectors') void load() })
  }, [load])

  return (
    <section className="connectors">
      <h2>Paid tools</h2>
      <p className="hint">
        Agents can use these to make sounds, voices or pictures for your project. Unlike your AI plans, they bill per use,
        with your own account at each service.
      </p>
      {!list && <p role="status">Loading…</p>}
      {list?.map((c) => <ConnectorCard key={c.id} connector={c} onChanged={load} onError={onError} />)}
    </section>
  )
}

function ConnectorCard({ connector: c, onChanged, onError }: { connector: ConnectorView; onChanged: () => Promise<void>; onError: (m: string) => void }) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const run = async (what: string, work: () => Promise<void>): Promise<void> => {
    setBusy(what)
    try { await work() } catch (e) { onError(messageOf(e)) }
    setBusy(null)
    await onChanged()
  }
  const save = (event: FormEvent) => {
    event.preventDefault()
    void run('Checking your key…', async () => { await api.setConnectorKey(c.id, key); setKey('') })
  }
  const paid = c.tools.filter((t) => t.paid).length

  return (
    <article className="setup connector" aria-label={`${c.name} connection`}>
      <div className="between">
        <strong>{c.name}</strong>
      </div>
      <p>{c.about}</p>
      <p className="warn-box">{c.cost}</p>

      {busy && <p role="status">{busy}</p>}
      {!busy && c.way && (
        <>
          <p className="ready">
            {c.way === 'account' ? `✓ Signed in with your ${c.name} account` : `✓ Connected with your ${c.name} API key`}
          </p>
          {c.starting && <p role="status">Starting {c.name}…</p>}
          {c.tools.length > 0 && <p className="hint">Agents can use {c.tools.length} of its tools; {paid} of them cost credits.</p>}
          <label className="check">
            <input type="checkbox" checked={c.ask} onChange={(e) => void run('Saving…', () => api.setConnectorAsk(c.id, e.target.checked))} />
            Ask me before each use that costs credits
          </label>
          {!c.ask && <p className="hint">Agents use it without asking. Every use still costs credits.</p>}
          <div className="row">
            {c.way === 'account'
              ? <button onClick={() => run('Signing out…', () => api.signOutConnector(c.id))}>Sign out</button>
              : <button onClick={() => run('Removing the key…', () => api.removeConnectorKey(c.id))}>Remove key</button>}
          </div>
          {c.way === 'account' && <p className="hint">You can also remove Ensemble’s access in your {c.name} account settings.</p>}
        </>
      )}
      {!busy && !c.way && c.account?.signingIn && (
        <div className="row">
          <p role="status">Waiting for you to approve in your browser…</p>
          <button className="quiet" onClick={() => void api.cancelConnectorSignIn(c.id)}>Cancel</button>
        </div>
      )}
      {!busy && !c.way && !c.account?.signingIn && (
        <>
          {c.account?.available && c.canSaveKeys && (
            <>
              <div className="row">
                <button className="primary" onClick={() => run(`Waiting for you to approve in your browser…`, () => api.signInConnector(c.id))}>Sign in with {c.name}</button>
              </div>
              <p className="hint">Opens {c.name}’s own page. Ensemble never sees your password.</p>
            </>
          )}
          {c.account && !c.account.available && (
            <p className="hint">Signing in with your {c.name} account is not ready in this version. Use an API key for now.</p>
          )}
          {c.account?.available ? (
            <details className="backup">
              <summary>Use an API key instead</summary>
              <KeyWay connector={c} save={save} keyValue={key} setKey={setKey} run={run} />
            </details>
          ) : <KeyWay connector={c} save={save} keyValue={key} setKey={setKey} run={run} />}
        </>
      )}
      {!busy && c.problem && <p className="error" role="alert">{c.problem}</p>}
    </article>
  )
}

interface KeyWayProps {
  connector: ConnectorView
  save: (event: FormEvent) => void
  keyValue: string
  setKey: (key: string) => void
  run: (what: string, work: () => Promise<void>) => Promise<void>
}

/** The backup way in: the service's own local server, with an API key. */
function KeyWay({ connector: c, save, keyValue, setKey, run }: KeyWayProps) {
  if (!c.canSaveKeys) return <p className="error">This computer has no safe place for keys, so Ensemble cannot keep one.</p>
  if (c.program) {
    return (
      <>
        <p>The key way needs {c.program.name}, a small program that runs {c.name}’s own tool server on this computer.</p>
        <div className="row">
          {c.program.canInstall && <button onClick={() => void run(`Installing ${c.program!.name}…`, () => api.installConnectorProgram(c.id))}>Install {c.program.name}</button>}
          <button className="quiet" onClick={() => void api.openLink(c.program!.url)}>About {c.program.name}</button>
        </div>
      </>
    )
  }
  return (
    <form className="key-form" onSubmit={save}>
      <label htmlFor={`key-${c.id}`}>Your {c.name} API key</label>
      <div className="row">
        <input id={`key-${c.id}`} type="password" autoComplete="off" spellCheck={false} value={keyValue} onChange={(e) => setKey(e.target.value)} />
        <button className="primary" disabled={!keyValue.trim()}>Save key</button>
      </div>
      <p className="hint">
        Kept in your computer’s keychain. Agents never see it; Ensemble uses it for them.{' '}
        <button type="button" className="quiet link" onClick={() => void api.openLink(c.keyUrl)}>Get a key from {c.name}</button>
      </p>
    </form>
  )
}
