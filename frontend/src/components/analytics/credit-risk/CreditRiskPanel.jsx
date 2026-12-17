import { useEffect, useState } from 'react'
import { fetchCustomerCreditRisk } from '../../../api/analytics'
import { Spinner, StatusBadge } from '../../ui'
import { money } from '../SalesTrendChart'
import './CreditRiskPanel.css'

// Display only. Contract: divya_enterprises/analytics/API.md "Phase 4 endpoints (credit-risk score)".
// Nothing here is wired to billing.

const BANDS = {
  high: { tone: 'OVERDUE', label: 'High risk' },
  medium: { tone: 'PENDING', label: 'Medium risk' },
  low: { tone: 'PAID', label: 'Low risk' },
  unknown: { tone: 'DRAFT', label: 'Not enough history' },
}

export function CreditRiskBadge({ band }) {
  const info = BANDS[band] || BANDS.unknown
  return <StatusBadge status={info.tone} label={info.label} />
}

function Tile({ label, value, hint }) {
  return <div className="credit-risk-tile">
    <dt>{label}</dt>
    <dd>{value}{hint && <small>{hint}</small>}</dd>
  </div>
}

export default function CreditRiskPanel({ customerId }) {
  const [state, setState] = useState({ status: 'loading', data: null, error: '' })

  useEffect(() => {
    let live = true
    fetchCustomerCreditRisk(customerId)
      .then((data) => { if (live) setState({ status: 'ready', data, error: '' }) })
      .catch(() => {
        if (live) setState({ status: 'error', data: null, error: '' })
      })
    return () => { live = false }
  }, [customerId])

  if (state.status === 'loading') {
    return <section className="credit-risk credit-risk-loading" aria-label="Credit risk"><Spinner label="Loading credit risk..." /></section>
  }
  // Like the Insights panel: a side panel that fails stays out of the way of the customer page.
  if (state.status === 'error') return null

  const { data } = state
  const f = data.factors || {}
  const exposure = f.exposure || {}
  const overdue = f.overdue || {}
  const delay = f.delay || {}
  const hasScore = data.score !== null && data.score !== undefined

  const exposureValue = exposure.source === 'no_limit' ? 'No limit set' : `${money(exposure.outstanding)} of ${money(exposure.credit_limit)}`
  const exposureHint = exposure.source === 'no_limit' ? `Owes ${money(exposure.outstanding)}` : undefined
  const lateValue = overdue.invoices_due == null ? '—' : `${overdue.late_or_open} of ${overdue.invoices_due}`
  const lateHint = overdue.invoices_due == null ? undefined : 'bills due'
  const delayValue = delay.avg_days_to_settle == null ? '—' : `${delay.avg_days_to_settle} days`
  const delayHint = delay.terms_days != null
    ? `terms: ${delay.terms_days} days${delay.terms_source === 'default' ? ' (default terms)' : ''}`
    : undefined

  return <section className="credit-risk" aria-labelledby="credit-risk-title">
    <div className="credit-risk-head">
      <h2 id="credit-risk-title">Credit risk</h2>
      <span className="credit-risk-tag">smart rules</span>
      <CreditRiskBadge band={data.band} />
      {hasScore && <span className="credit-risk-score">Score {data.score} / 100</span>}
    </div>
    {data.reasons?.length > 0 && <ul className="credit-risk-reasons">{data.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}

    <dl className="credit-risk-tiles">
      <Tile label="Credit used" value={exposureValue} hint={exposureHint} />
      <Tile label="Paid late" value={lateValue} hint={lateHint} />
      <Tile label="Days to settle" value={delayValue} hint={delayHint} />
    </dl>

    <details className="credit-risk-how">
      <summary>How this is worked out</summary>
      <p>{data.formula}</p>
      <p>Shown for information only. It never blocks or changes billing.</p>
    </details>
  </section>
}
