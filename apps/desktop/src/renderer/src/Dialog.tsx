import { useEffect, useRef, type ReactNode } from 'react'

interface Props {
  title: string
  confirm: string
  busy?: boolean
  children: ReactNode
  onConfirm: () => void
  onCancel: () => void
}

export function Dialog({ title, confirm, busy, children, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    el?.showModal()
    return () => el?.close()
  }, [])

  return (
    <dialog ref={ref} aria-labelledby="dialog-title" onCancel={(e) => { e.preventDefault(); onCancel() }}>
      <h2 id="dialog-title">{title}</h2>
      {children}
      <div className="row end">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy} onClick={onConfirm}>{confirm}</button>
      </div>
    </dialog>
  )
}
