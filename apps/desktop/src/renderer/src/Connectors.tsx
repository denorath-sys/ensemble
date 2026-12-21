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
  const run = async (what: string, work: () => Promise<void>) => {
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
        {c.hasKey && c.tools.length > 0 && <span className="ready">✓ Connected</span>}
      </div>
      <p>{c.about}</p>
      <p className="warn-box">{c.cost}</p>

      {busy && <p role="status">{busy}</p>}
      {!busy && c.program && (
        <>
          <p>{c.name} needs {c.program.name}, a small program that runs {c.name}’s own tool server on this computer.</p>
          <div className="row">
            {c.program.canInstall && <button className="primary" onClick={() => run(`Installing ${c.program!.name}…`, () => api.installConnectorProgram(c.id))}>Install {c.program.name}</button>}
            <button className="quiet" onClick={() => void api.openLink(c.program!.url)}>About {c.program.name}</button>
          </div>
        </>
      )}
      {!busy && !c.program && !c.canSaveKeys && <p className="error">This computer has no safe place for keys, so Ensemble cannot keep one.</p>}
      {!busy && !c.program && c.canSaveKeys && !c.hasKey && (
        <form className="key-form" onSubmit={save}>
          <label htmlFor={`key-${c.id}`}>Your {c.name} API key</label>
          <div className="row">
            <input id={`key-${c.id}`} type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
            <button className="primary" disabled={!key.trim()}>Save key</button>
          </div>
          <p className="hint">
            Kept in your computer’s keychain. Agents never see it; Ensemble uses it for them.{' '}
            <button type="button" className="quiet link" onClick={() => void api.openLink(c.keyUrl)}>Get a key from {c.name}</button>
          </p>
        </form>
      )}
      {!busy && c.hasKey && (
        <>
          {c.starting && <p role="status">Starting {c.name}…</p>}
          {c.tools.length > 0 && <p className="hint">Agents can use {c.tools.length} of its tools; {paid} of them cost credits.</p>}
          <label className="check">
            <input type="checkbox" checked={c.ask} onChange={(e) => void run('Saving…', () => api.setConnectorAsk(c.id, e.target.checked))} />
            Ask me before each use that costs credits
          </label>
          {!c.ask && <p className="hint">Agents use it without asking. Every use still costs credits.</p>}
          <div className="row"><button onClick={() => run('Removing the key…', () => api.removeConnectorKey(c.id))}>Remove key</button></div>
        </>
      )}
      {!busy && c.problem && <p className="error" role="alert">{c.problem}</p>}
    </article>
  )
}
