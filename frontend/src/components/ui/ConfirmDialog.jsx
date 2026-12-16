import { useEffect, useRef } from 'react'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// `children` turns the dialog into a small form dialog (e.g. reverse a
// payment): focus starts on its first field and `busy` disables Confirm.
export default function ConfirmDialog({
  open = true, title, body, tone = 'default', confirmLabel = 'Confirm', cancelLabel = 'Cancel', onConfirm, onCancel,
  children, busy = false,
}) {
  const dialogRef = useRef(null)
  const cancelRef = useRef(null)
  const returnFocus = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    returnFocus.current = document.activeElement
    const firstField = dialogRef.current?.querySelector('.ui-modal-content input, .ui-modal-content select, .ui-modal-content textarea')
    ;(firstField || cancelRef.current)?.focus()
    return () => {
      const el = returnFocus.current
      if (el && typeof el.focus === 'function' && document.contains(el)) el.focus()
    }
  }, [open])

  if (!open) return null

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onCancel?.()
      return
    }
    if (event.key !== 'Tab') return
    const nodes = dialogRef.current?.querySelectorAll(FOCUSABLE)
    if (!nodes?.length) return
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  return (
    <div className="ui-modal-backdrop" onKeyDown={onKeyDown}>
      <div
        ref={dialogRef}
        className="ui-modal"
        role={children ? 'dialog' : 'alertdialog'}
        aria-modal="true"
        aria-labelledby="ui-confirm-title"
        aria-describedby={body ? 'ui-confirm-body' : undefined}
      >
        <h2 id="ui-confirm-title" className="ui-modal-title">{title}</h2>
        {body && <p id="ui-confirm-body" className="ui-modal-body">{body}</p>}
        {children && <div className="ui-modal-content">{children}</div>}
        <div className="ui-modal-actions">
          <button ref={cancelRef} type="button" className="btn btn-ghost" onClick={onCancel}>{cancelLabel}</button>
          <button type="button" className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy} aria-busy={busy || undefined}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  )
}
