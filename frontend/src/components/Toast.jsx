import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

// One app-wide toast surface for errors (and the odd confirmation) that
// must not be missed: fixed top-center, auto-dismiss, manual close. Not a
// modal: it never blocks the form underneath.
//
//   const toast = useToast()
//   toast.error('Not enough stock for Mixture 100 — only 40 pieces available.')
//
// Pages keep their inline <StatusMessage> as a fallback; the toast is the
// primary, visible surface. Outside a <ToastProvider> (e.g. isolated page
// tests) useToast() returns a no-op so pages still render.

export const TOAST_DURATION_MS = 5000
const MAX_VISIBLE = 3

const ToastContext = createContext(null)
const NOOP_TOAST = Object.freeze({ show: () => null, error: () => null, success: () => null, dismiss: () => {} })

export function ToastProvider({ children, duration = TOAST_DURATION_MS }) {
  const [toasts, setToasts] = useState([])
  const timers = useRef(new Map())
  const nextId = useRef(1)

  const dismiss = useCallback((id) => {
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const show = useCallback(({ message, type = 'error' }) => {
    const text = typeof message === 'string' ? message.trim() : ''
    if (!text) return null
    const id = nextId.current++
    setToasts((current) => {
      // Re-submitting the same failing form replaces its toast (and restarts
      // the timer) instead of stacking copies.
      const kept = current.filter((toast) => toast.message !== text)
      return [...kept, { id, message: text, type }].slice(-MAX_VISIBLE)
    })
    timers.current.set(id, setTimeout(() => dismiss(id), duration))
    return id
  }, [dismiss, duration])

  useEffect(() => {
    const pending = timers.current
    return () => { pending.forEach((timer) => clearTimeout(timer)); pending.clear() }
  }, [])

  const api = useMemo(() => ({
    show,
    dismiss,
    error: (message) => show({ message, type: 'error' }),
    success: (message) => show({ message, type: 'success' }),
  }), [show, dismiss])

  return <ToastContext.Provider value={api}>
    {children}
    <div className="toast-region">
      {toasts.map((toast) => <div
        key={toast.id}
        className={`toast toast-${toast.type}`}
        role={toast.type === 'error' ? 'alert' : 'status'}
      >
        <span className="toast-icon" aria-hidden="true">{toast.type === 'error' ? '!' : '✓'}</span>
        <p className="toast-message">{toast.message}</p>
        <button type="button" className="toast-close" aria-label="Dismiss message" onClick={() => dismiss(toast.id)}>×</button>
      </div>)}
    </div>
  </ToastContext.Provider>
}

export function useToast() {
  return useContext(ToastContext) || NOOP_TOAST
}
