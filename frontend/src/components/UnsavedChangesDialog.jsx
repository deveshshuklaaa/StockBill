import { useEffect, useRef } from 'react'
import { Icon } from './ui'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export default function UnsavedChangesDialog({
  isOpen,
  title = 'Unsaved Changes',
  message = 'You have unsaved changes. What would you like to do before leaving?',
  isSaving = false,
  error = '',
  onSaveDraft,
  onLeaveWithoutSaving,
  onCancel,
}) {
  const dialogRef = useRef(null)
  const cancelRef = useRef(null)

  useEffect(() => {
    if (!isOpen) return undefined
    const previous = document.activeElement
    cancelRef.current?.focus()
    return () => {
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus()
    }
  }, [isOpen])

  if (!isOpen) return null

  const onKeyDown = (event) => {
    if (event.key === 'Escape' && !isSaving) {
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
    <div
      ref={dialogRef}
      className="ui-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unsaved-changes-dialog-title"
      onKeyDown={onKeyDown}
    >
      <div className="ui-modal">
        <h2 id="unsaved-changes-dialog-title" className="ui-modal-title">{title}</h2>
        <p className="ui-modal-body">{message}</p>

        {error && <div role="alert" className="status-message error mt-3">{error}</div>}

        <div className="ui-modal-actions unsaved-actions">
          <button ref={cancelRef} type="button" className="btn btn-ghost" onClick={onCancel} disabled={isSaving}>
            Cancel
          </button>
          <button type="button" className="btn btn-danger" onClick={onLeaveWithoutSaving} disabled={isSaving}>
            <Icon name="x" /> Leave Without Saving
          </button>
          <button type="button" className="btn btn-primary" onClick={onSaveDraft} disabled={isSaving} aria-busy={isSaving || undefined}>
            <Icon name="save" /> {isSaving ? 'Saving Draft...' : 'Save as Draft'}
          </button>
        </div>
      </div>
    </div>
  )
}
