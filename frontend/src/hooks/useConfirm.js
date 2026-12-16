import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState } from 'react'
import ConfirmDialog from '../components/ui/ConfirmDialog'

// const confirm = useConfirm()
// if (await confirm({ title: 'Delete invoice?', body: '...', tone: 'danger', confirmLabel: 'Delete' })) ...
// Resolves true on confirm, false on cancel / Esc. Outside a <ConfirmProvider> it resolves false.

const ConfirmContext = createContext(null)
const NO_PROVIDER = () => Promise.resolve(false)

export function ConfirmProvider({ children }) {
  const [options, setOptions] = useState(null)
  const resolver = useRef(null)

  const settle = useCallback((value) => {
    resolver.current?.(value)
    resolver.current = null
    setOptions(null)
  }, [])

  const confirm = useCallback((opts = {}) => new Promise((resolve) => {
    resolver.current?.(false)
    resolver.current = resolve
    setOptions(opts)
  }), [])

  useEffect(() => () => { resolver.current?.(false) }, [])

  return createElement(
    ConfirmContext.Provider,
    { value: confirm },
    children,
    options && createElement(ConfirmDialog, {
      ...options,
      open: true,
      onConfirm: () => settle(true),
      onCancel: () => settle(false),
    }),
  )
}

export function useConfirm() {
  return useContext(ConfirmContext) || NO_PROVIDER
}
