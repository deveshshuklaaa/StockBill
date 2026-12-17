import { useEffect, useState } from 'react'
import { fetchCreditRiskBand } from '../../../api/analytics'
import { useAuth } from '../../../context/AuthContext'
import './CreditRiskHint.css'

// Display-only hint shown while a credit bill is made. It never affects submitting; failures render nothing.
const MESSAGES = {
  medium: 'Credit risk: medium. This customer has paid late before; consider collecting part payment.',
  high: 'Credit risk: high. Check with the owner before giving more credit.',
}

export default function CreditRiskHint({ customerId, active }) {
  const user = useAuth()?.user
  const [bands, setBands] = useState({})
  const isAdmin = user?.role === 'admin' || user?.normalized_role === 'admin'
  const cached = customerId != null && Object.prototype.hasOwnProperty.call(bands, customerId)

  useEffect(() => {
    if (!active || customerId == null || cached) return undefined
    let cancelled = false
    fetchCreditRiskBand(customerId)
      .then((data) => { if (!cancelled) setBands((prev) => ({ ...prev, [customerId]: data?.band || 'unknown' })) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [active, customerId, cached])

  if (!active || customerId == null) return null
  const band = bands[customerId]
  const message = MESSAGES[band]
  if (!message) return null

  return (
    <p className={`credit-risk-hint credit-risk-hint-${band}`} role="status">
      <span>{message}</span>{' '}
      <span className="credit-risk-hint-muted">(smart rules, for information only)</span>
      {isAdmin && (
        <>{' '}<a href={`/customers/${customerId}`} target="_blank" rel="noopener noreferrer">See why</a></>
      )}
    </p>
  )
}
