import { ATTACHMENT_LIMIT, type Attachment } from '@ensemble/core/types'
import { useState, type ClipboardEvent, type DragEvent } from 'react'
import { attachmentUrl } from '../../api'
import { api } from './api'

type Run = (work: () => Promise<void>) => Promise<void>

/** The files that go along with the next message. They can be chosen, dropped on the box, or pasted. */
export function useAttachments(run: Run) {
  const [files, setFiles] = useState<Attachment[]>([])
  const [adding, setAdding] = useState(false)
  const [over, setOver] = useState(false)

  const add = async (picked: File[]) => {
    if (picked.length === 0) return
    setAdding(true)
    await run(async () => {
      for (const file of picked) {
        if (file.size > ATTACHMENT_LIMIT) throw new Error(`“${file.name}” is too large. Files can be up to ${ATTACHMENT_LIMIT / 1024 / 1024} MB.`)
        const added = await api.addAttachment(file.name, await file.arrayBuffer())
        setFiles((old) => [...old, added])
      }
    })
    setAdding(false)
  }
  const remove = (id: string) => {
    setFiles((old) => old.filter((f) => f.id !== id))
    void run(() => api.removeAttachment(id))
  }
  return {
    files, adding, add, remove,
    ids: files.map((f) => f.id),
    clear: () => setFiles([]),
    /** For the box around the text field. */
    box: {
      className: over ? 'box over' : 'box',
      onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => { e.preventDefault(); setOver(false); void add([...e.dataTransfer.files]) },
      onPaste: (e: ClipboardEvent) => {
        // Some programs put a picture of the text next to the text itself. Then the text is meant.
        if (e.clipboardData.files.length === 0 || e.clipboardData.getData('text/plain')) return
        e.preventDefault()
        void add([...e.clipboardData.files])
      }
    }
  }
}

export function AttachButton({ to }: { to: ReturnType<typeof useAttachments> }) {
  return (
    <label className="attach" title="Attach pictures or files">
      <input type="file" multiple aria-label="Attach files" onChange={(e) => { void to.add([...(e.target.files ?? [])]); e.target.value = '' }} />
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5l-8.2 8.2a5.3 5.3 0 0 1-7.5-7.5l8.6-8.6a3.5 3.5 0 0 1 5 5l-8.6 8.6a1.8 1.8 0 0 1-2.5-2.5l7.8-7.8" /></svg>
    </label>
  )
}

/** What is attached. With `onRemove` it can still be taken back. */
export function AttachedFiles({ files, adding = false, onRemove }: { files: Attachment[]; adding?: boolean; onRemove?: (id: string) => void }) {
  if (files.length === 0 && !adding) return null
  return (
    <ul className="attached" aria-label="Attached files">
      {files.map((f) => (
        <li key={f.id} title={f.name}>
          {f.kind === 'image' ? <img src={attachmentUrl(f.id)} alt="" /> : <span className="sheet" aria-hidden="true">{f.name.split('.').at(-1)!.slice(0, 4)}</span>}
          <span className="attached-name">{f.name}</span>
          {onRemove && <button type="button" className="quiet" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f.id)}>×</button>}
        </li>
      ))}
      {adding && <li className="hint">Adding…</li>}
    </ul>
  )
}
