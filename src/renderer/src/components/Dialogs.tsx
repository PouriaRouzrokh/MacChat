import { useEffect, useRef, type ReactNode } from 'react'

/** A native modal sheet: Escape closes it, focus moves inside, the window behind is inert. */
export function Sheet({ open, onClose, className, children, label }: { open: boolean; onClose: () => void; className?: string; children: ReactNode; label: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      className={`sheet ${className ?? ''}`}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose()
      }}
    >
      {open && children}
    </dialog>
  )
}

interface ConfirmProps {
  open: boolean
  title: string
  children: ReactNode
  confirmLabel: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
  cancelLabel?: string
}

export function Confirm({ open, title, children, confirmLabel, danger, onConfirm, onCancel, cancelLabel = 'Cancel' }: ConfirmProps) {
  return (
    <Sheet open={open} onClose={onCancel} className="confirm" label={title}>
      <div className="body">
        <h2>{title}</h2>
        {children}
      </div>
      <div className="sheet-foot">
        <button type="button" className="btn" onClick={onCancel} autoFocus>
          {cancelLabel}
        </button>
        <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Sheet>
  )
}

export function Toast({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  return (
    <div className="toast" role="status">
      <span>{text}</span>
      {action && (
        <button type="button" className="btn" onClick={onAction}>
          {action}
        </button>
      )}
    </div>
  )
}
