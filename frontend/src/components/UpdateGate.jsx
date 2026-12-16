import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { isUpdateReady, onUpdateReady } from '../pwa/updates'
import { Icon } from './ui'

// Applies a downloaded deploy at a safe moment: the next route change
// reloads into the new version. Until then a banner offers to reload now.
export default function UpdateGate({ reload = () => window.location.reload() }) {
  const [ready, setReady] = useState(isUpdateReady)
  const location = useLocation()
  const firstPath = useRef(location.pathname)

  useEffect(() => onUpdateReady(() => setReady(true)), [])

  useEffect(() => {
    if (location.pathname === firstPath.current) return
    firstPath.current = location.pathname
    if (ready) reload()
  }, [location.pathname, ready, reload])

  if (!ready) return null
  return (
    <div className="update-banner no-print" role="status">
      <Icon name="refresh" size={16} />
      <span>A new version of StockBill is ready. It loads on your next page change.</span>
      <button type="button" className="btn btn-sm btn-secondary" onClick={reload}>Reload now</button>
    </div>
  )
}
