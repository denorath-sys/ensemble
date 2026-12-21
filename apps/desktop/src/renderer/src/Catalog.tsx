import { useCallback, useEffect, useState } from 'react'
import type { CatalogView } from '../../api'
import { api, messageOf, onChange } from './api'
import { Dialog } from './Dialog'

type Entry = CatalogView['entries'][number]

const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Agents from the public ACP registry. Nothing is installed without the user's OK. */
export function Catalog({ onError }: { onError: (message: string) => void }) {
  const [view, setView] = useState<CatalogView | null>(null)
  const [chosen, setChosen] = useState<Entry | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (refresh: boolean) => {
    try { setView(await api.getCatalog(refresh)) } catch (e) { onError(messageOf(e)) }
  }, [onError])
  useEffect(() => {
    void load(false)
    return onChange((what) => { if (what === 'catalog') void load(false) })
  }, [load])

  const install = async () => {
    const entry = chosen!
    setChosen(null)
    setBusy(true)
    try {
      await api.installFromCatalog(entry.id)
      setAdded(entry.name)
    } catch (e) { onError(messageOf(e)) }
    setBusy(false)
    void load(false)
  }

  if (!view) return <section className="catalog"><p role="status">Loading the catalogue…</p></section>

  const groups: [string, string, Entry[]][] = [
    ['Can be added', 'Ensemble talks to them through ACP, an open protocol for coding agents. “Tested” means Ensemble has run a real task with it.',
      view.entries.filter((e) => (e.verdict === 'should_work' || e.verdict === 'tested') && e.install)],
    ['Already in Ensemble', '', view.entries.filter((e) => e.verdict === 'built_in')],
    ['Not allowed', 'Ensemble only runs an agent maker’s own program, under its terms.', view.entries.filter((e) => e.verdict === 'not_allowed')],
    ['Not available for this computer', '', view.entries.filter((e) => e.verdict !== 'not_allowed' && e.verdict !== 'built_in' && !e.install)]
  ]

  return (
    <section className="catalog">
      <div className="between">
        <p className="hint">More agents that speak ACP, an open protocol for coding agents.</p>
        <button disabled={busy} onClick={() => load(true)}>Check for new agents</button>
      </div>
      <p className="hint">
        From the public ACP registry{view.fetchedAt ? `, as of ${date.format(view.fetchedAt)}` : ''}.
        {view.offline ? ' The registry could not be reached, so this is the last list Ensemble saw.' : ''}
      </p>
      {added && (
        <p className="notice" role="status">
          {added} is added. Connect it under “Your agents”, then add it to a project’s team.
        </p>
      )}
      {groups.map(([title, about, entries]) => entries.length > 0 && (
        <div className="catalog-group" key={title}>
          <h3>{title} <span className="hint">({entries.length})</span></h3>
          {about && <p className="hint">{about}</p>}
          <ul className="catalog-list">
            {entries.map((e) => <EntryView key={e.id} entry={e} busy={busy} onAdd={() => setChosen(e)} />)}
          </ul>
        </div>
      ))}
      {chosen && (
        <Dialog title={`Add ${chosen.name}?`} confirm="Add" onConfirm={install} onCancel={() => setChosen(null)}>
          <p>{whereFrom(chosen)} It goes into Ensemble’s own folder, and its settings and sign-in stay there too.</p>
          {chosen.verdict !== 'tested' && <p>Ensemble has not run a task with {chosen.name} yet. It should work, but it may not.</p>}
          <p>Some plans do not allow use in other apps. Check {chosen.name}’s terms before you sign in.</p>
        </Dialog>
      )}
    </section>
  )
}

function EntryView({ entry, busy, onAdd }: { entry: Entry; busy: boolean; onAdd: () => void }) {
  const canAdd = (entry.verdict === 'should_work' || entry.verdict === 'tested') && entry.install && !entry.installed
  return (
    <li className="catalog-entry" aria-label={entry.name}>
      <div className="between">
        <strong>{entry.name}</strong>
        {entry.installed && entry.verdict !== 'built_in' && <span className="ready">✓ Added</span>}
        {entry.installing && <span className="status" role="status">Installing…</span>}
        {canAdd && !entry.installing && <button disabled={busy} onClick={onAdd}>Add</button>}
      </div>
      <span className="hint">
        {[entry.makers && `by ${entry.makers}`, `version ${entry.version}`, entry.license, entry.verdict === 'tested' ? 'Tested' : null].filter(Boolean).join(' · ')}
      </span>
      {entry.description && <p>{entry.description}</p>}
      {entry.reason && <p className="hint">{entry.reason}</p>}
      {entry.website && <button className="quiet link" onClick={() => void api.openLink(entry.website!)}>Website</button>}
    </li>
  )
}

function whereFrom(entry: Entry): string {
  const install = entry.install!
  if (install.kind === 'download') {
    const host = new URL(install.url).host
    return `Ensemble downloads ${entry.name} ${entry.version} from ${host}${install.sha256 ? ' and checks that it arrived unchanged.' : '. The registry gives no checksum for it.'}`
  }
  if (install.kind === 'npm') return `Ensemble installs ${entry.name} ${entry.version} with npm, which needs Node.js on this computer.`
  return `Ensemble installs ${entry.name} ${entry.version} with uv, which needs to be on this computer.`
}
