import type { FileKind, ResultFile } from '@ensemble/core/types'
import { useEffect, useState } from 'react'
import { previewUrl } from '../../api'
import { api } from './api'
import { Text } from './Text'

type Run = (work: () => Promise<void>) => Promise<void>
const CHANGE = { made: 'new', changed: 'changed', removed: 'removed' }

/** The project's files next to the conversation: pages run, pictures and sounds show, and changes can be read. */
export function ResultView({ projectId, requestId, version, run, onClose }: {
  projectId: string
  /** Null: just the project's files. */
  requestId: string | null
  /** Changes when the project folder does, so what is shown is fresh. */
  version: unknown
  run: Run
  onClose: () => void
}) {
  const [files, setFiles] = useState<ResultFile[] | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [tab, setTab] = useState<'result' | 'changes'>('result')
  const [reload, setReload] = useState(0)
  useEffect(() => { void run(async () => setFiles((await api.getResult(projectId, requestId)).files)) }, [projectId, requestId, version, reload, run])
  useEffect(() => {
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open], .popover')) onClose() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [onClose])

  const file = files?.find((f) => f.path === chosen) ?? (files && bestOf(files))
  const touched = files?.filter((f) => f.change) ?? []
  const others = files?.filter((f) => !f.change) ?? []
  const canCompare = file?.change && requestId && (file.kind === 'text' || file.kind === 'page' || file.path.endsWith('.svg'))
  const showChanges = canCompare && (tab === 'changes' || file.change === 'removed')
  const fresh = `${String(version)}.${reload}`
  const option = (f: ResultFile) => <option key={f.path} value={f.path}>{f.path}{f.change ? ` (${CHANGE[f.change]})` : ''}</option>
  return (
    <aside className="result" aria-label="Result">
      <header className="top">
        <select aria-label="File" value={file?.path ?? ''} onChange={(e) => { setChosen(e.target.value); setTab('result') }}>
          {touched.length > 0 && <optgroup label="Made or changed">{touched.map(option)}</optgroup>}
          {others.length > 0 && <optgroup label={touched.length > 0 ? 'Other files' : 'Files'}>{others.map(option)}</optgroup>}
        </select>
        <div className="meta">
          {canCompare && (
            <span className="seg" role="radiogroup" aria-label="What to show">
              <label><input type="radio" name="result-tab" checked={!showChanges} disabled={file.change === 'removed'} onChange={() => setTab('result')} />Result</label>
              <label><input type="radio" name="result-tab" checked={!!showChanges} onChange={() => setTab('changes')} />What changed</label>
            </span>
          )}
          <button className="quiet" aria-label="Load again" title="Load again" onClick={() => setReload(reload + 1)}>↻</button>
          {file && file.change !== 'removed' && <button className="quiet" onClick={() => run(() => api.revealFile(projectId, file.path))}>Show in folder</button>}
          <button className="quiet" aria-label="Close the result" onClick={onClose}>✕</button>
        </div>
      </header>
      {files?.length === 0 && <p className="empty pad">There are no files yet.</p>}
      {file && (showChanges
        ? <Changes key={`${file.path} ${fresh}`} projectId={projectId} requestId={requestId} file={file.path} run={run} />
        : <Shown key={`${file.path} ${fresh}`} kind={file.kind} projectId={projectId} file={file.path} fresh={fresh} run={run} />)}
    </aside>
  )
}

/** What the user most likely wants to see: a page, if there is one. */
function bestOf(files: ResultFile[]): ResultFile | null {
  const there = files.filter((f) => f.change !== 'removed')
  const touched = there.filter((f) => f.change)
  const page = (from: ResultFile[]) => from.find((f) => /(^|\/)index\.html?$/i.test(f.path)) ?? from.find((f) => f.kind === 'page')
  // A new style or picture is best seen on the page that uses it.
  const forPage = touched.some((f) => /\.(css|m?js|json|svg|png|jpe?g|webp|gif)$/i.test(f.path))
  return page(touched) ?? ((forPage || touched.length === 0) ? page(there) : undefined)
    ?? touched.find((f) => f.kind !== 'text') ?? touched[0] ?? there[0] ?? files[0] ?? null
}

function Shown({ kind, projectId, file, fresh, run }: { kind: FileKind; projectId: string; file: string; fresh: string; run: Run }) {
  const url = `${previewUrl(projectId, file)}?v=${encodeURIComponent(fresh)}`
  switch (kind) {
    // The page has an address of its own, so being "same origin" gives it its own storage and nothing of the app's.
    case 'page': return <iframe title={`Preview of ${file}`} src={url} sandbox="allow-scripts allow-same-origin allow-forms allow-modals" referrerPolicy="no-referrer" />
    case 'image': return <div className="pad centre"><img src={url} alt={file} /></div>
    case 'sound': return <div className="pad centre"><audio controls src={url} aria-label={file} /></div>
    case 'video': return <div className="pad centre"><video controls src={url} aria-label={file} /></div>
    default: return <Written projectId={projectId} file={file} run={run} />
  }
}

function Written({ projectId, file, run }: { projectId: string; file: string; run: Run }) {
  const [text, setText] = useState<string | null | undefined>(undefined)
  useEffect(() => { void run(async () => setText(await api.getText(projectId, file))) }, [projectId, file, run])
  if (text === undefined) return null
  if (text === null) return <p className="empty pad">This file cannot be shown here. Use “Show in folder” to open it with another app.</p>
  return /\.(md|markdown)$/i.test(file) ? <div className="pad"><Text>{text}</Text></div> : <pre className="pad code" tabIndex={0}>{text}</pre>
}

function Changes({ projectId, requestId, file, run }: { projectId: string; requestId: string; file: string; run: Run }) {
  const [diff, setDiff] = useState<string | null>(null)
  useEffect(() => { void run(async () => setDiff(await api.getDiff(projectId, requestId, file))) }, [projectId, requestId, file, run])
  if (diff === null) return null
  const lines = readDiff(diff)
  if (lines.length === 0) return <p className="empty pad">Nothing to compare line by line.</p>
  return (
    <div className="diff" role="table" aria-label={`What changed in ${file}`} tabIndex={0}>
      {lines.map((l, n) => (
        <div key={n} role="row" className={l.kind}><span role="cell" aria-label={l.kind === 'added' ? 'added' : l.kind === 'gone' ? 'removed' : undefined}>{l.kind === 'added' ? '+' : l.kind === 'gone' ? '−' : ''}</span><code role="cell">{l.text}</code></div>
      ))}
    </div>
  )
}

interface DiffLine { kind: 'added' | 'gone' | 'same' | 'gap'; text: string }

/** Only the lines themselves. The headers mean nothing to someone who does not write code. */
function readDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = []
  let inside = false
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) inside = false
    else if (line.startsWith('@@')) { inside = true; if (out.length) out.push({ kind: 'gap', text: '⋯' }) }
    else if (inside && !line.startsWith('\\')) {
      out.push({ kind: line[0] === '+' ? 'added' : line[0] === '-' ? 'gone' : 'same', text: line.slice(1) })
    }
  }
  return out
}
