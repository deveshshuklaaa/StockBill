import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { fetchCustomerCreditRisk, fetchCustomerInsights } from '../api/analytics'
import { apiErrorMessage } from '../api/client'
import { fetchCustomer, fetchCustomerReport, recordPayment } from '../api/customers'
import { CreditRiskBadge } from '../components/analytics/credit-risk/CreditRiskPanel'
import SegmentBadge, { BuyingLessBadge } from '../components/analytics/SegmentBadge'
import StatusMessage from '../components/StatusMessage'
import { useToast } from '../components/Toast'
import { useAuth } from '../context/AuthContext'
import { invoiceLabel } from '../utils/format'
import { BackIcon, PlusIcon } from './icons'
import { Empty, money, PAYMENT_STATUS_LABELS, shortDate } from './ui'

const PAYMENT_METHODS = [
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['bank', 'Bank'],
  ['card', 'Card'],
  ['cheque', 'Cheque'],
]

const RECENT_INVOICES = 10

// One customer on a phone: what they owe, recent invoices, and an inline
// "Record payment" form (the same /payments/ call as the desktop ledger).
export default function MobileCustomerDetail() {
  const { id } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()
  const isAdmin = useAuth()?.user?.role === 'admin'
  const [insights, setInsights] = useState(null)
  const [creditRisk, setCreditRisk] = useState(null)
  const [customer, setCustomer] = useState(null)
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [showPayment, setShowPayment] = useState(searchParams.get('pay') === '1')
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('cash')
  const [reference, setReference] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(() => Promise.all([fetchCustomer(id), fetchCustomerReport(id)])
    .then(([customerData, reportData]) => { setCustomer(customerData); setReport(reportData) })
    .catch((err) => setError(apiErrorMessage(err))), [id])

  useEffect(() => { load() }, [load])

  // Admin-only segment badges; failures just hide the row.
  useEffect(() => {
    if (!isAdmin) return undefined
    let live = true
    fetchCustomerInsights(id).then((data) => { if (live) setInsights({ ...data, forId: id }) }).catch(() => {})
    return () => { live = false }
  }, [id, isAdmin])

  // Admin-only credit-risk badge (medium/high only); failures just hide it.
  useEffect(() => {
    if (!isAdmin) return undefined
    let live = true
    fetchCustomerCreditRisk(id).then((data) => { if (live) setCreditRisk({ band: data.band, forId: id }) }).catch(() => {})
    return () => { live = false }
  }, [id, isAdmin])

  function goBack() {
    if (window.history.length > 1) navigate(-1)
    else navigate('/customers')
  }

  async function submitPayment(event) {
    event.preventDefault()
    if (!(Number(amount) > 0)) { setError('Enter a payment amount greater than zero.'); return }
    setSaving(true); setError('')
    try {
      await recordPayment({ customer: Number(id), amount, paymentMethod: method, referenceNumber: reference.trim() })
      toast.success?.(`Payment of ${money(amount)} recorded.`)
      setAmount(''); setReference(''); setMethod('cash'); setShowPayment(false)
      await load()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const showInsightBadges = insights?.forId === id && Boolean(insights.rfm?.segment || insights.at_risk?.status === 'at_risk')
  const showCreditBadge = creditRisk?.forId === id && (creditRisk.band === 'medium' || creditRisk.band === 'high')
  const outstanding = Number(report?.outstanding_balance || 0)
  const invoices = (report?.invoices || []).filter((inv) => inv.state !== 'CANCELLED').slice(0, RECENT_INVOICES)

  return <section className="m-screen">
    <div className="m-back-row">
      <button type="button" className="m-icon-button" aria-label="Back" onClick={goBack}><BackIcon /></button>
      <span className="m-eyebrow">Customer</span>
    </div>
    <StatusMessage>{error}</StatusMessage>
    {!report ? (!error && <div className="m-empty">Loading customer…</div>) : <>
      <header className="m-customer-head">
        <h1>{report.customer_name}</h1>
        {customer?.contact_info && <a className="m-card-sub" href={`tel:${String(customer.contact_info).replace(/[^\d+]/g, '')}`}>{customer.contact_info}</a>}
      </header>
      {isAdmin && (showInsightBadges || showCreditBadge) && <div className="m-badges" aria-label="Customer insights">
        {showInsightBadges && insights.rfm?.segment && <SegmentBadge segment={insights.rfm.segment} />}
        {showInsightBadges && insights.at_risk?.status === 'at_risk' && <BuyingLessBadge />}
        {showCreditBadge && <CreditRiskBadge band={creditRisk.band} />}
      </div>}

      <div className={outstanding > 0 ? 'm-balance m-balance-due' : 'm-balance'}>
        <span className="m-stat-label">Outstanding balance</span>
        <strong data-testid="customer-outstanding">{money(report.outstanding_balance)}</strong>
        {Number(report.credit_limit) > 0 && <span className="m-stat-hint">Credit limit {money(report.credit_limit)} · available {money(report.available_credit)}</span>}
      </div>

      {!showPayment ? <div className="m-actions m-actions-2">
        <button type="button" className="m-action m-action-primary" onClick={() => setShowPayment(true)} disabled={report.is_active === false}>Record payment</button>
        <Link to={`/invoices/new?customer=${id}`} className="m-action"><PlusIcon /><span>New order</span></Link>
      </div> : <form className="m-panel m-pay-form" onSubmit={submitPayment} aria-label="Record payment">
        <h2>Record payment</h2>
        <label className="m-field">
          <span className="m-field-label">Amount (₹)</span>
          <input type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" aria-label="Payment amount" autoFocus />
        </label>
        {outstanding > 0 && <button type="button" className="m-link-button" onClick={() => setAmount(outstanding.toFixed(2))}>Full balance {money(outstanding)}</button>}
        <div className="m-field">
          <span className="m-field-label">Method</span>
          <div className="m-chips" role="group" aria-label="Payment method">
            {PAYMENT_METHODS.map(([value, label]) => <button key={value} type="button" className={method === value ? 'm-chip selected' : 'm-chip'} aria-pressed={method === value} onClick={() => setMethod(value)}>{label}</button>)}
          </div>
        </div>
        {method !== 'cash' && <label className="m-field">
          <span className="m-field-label">Reference (optional)</span>
          <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UPI ref / cheque no" aria-label="Payment reference" />
        </label>}
        <div className="m-actions m-actions-2">
          <button type="button" className="m-btn m-btn-lg" onClick={() => setShowPayment(false)} disabled={saving}>Cancel</button>
          <button type="submit" className="m-btn m-btn-primary m-btn-lg" disabled={saving}>{saving ? 'Saving…' : 'Save payment'}</button>
        </div>
      </form>}

      <h2 className="m-section-title">Recent invoices</h2>
      {invoices.length === 0 ? <Empty>No invoices for this customer yet.</Empty> : <ul className="m-list">
        {invoices.map((inv) => <li key={inv.id}>
          <Link to={`/invoices/${inv.id}`} className="m-card m-card-row">
            <span className="m-card-main">
              <span className="m-card-title">{invoiceLabel(inv)}</span>
              <span className="m-card-sub">{shortDate(inv.invoice_date)}{inv.state === 'DRAFT' ? ' · Draft' : ''}</span>
            </span>
            <span className="m-card-end m-card-end-stack">
              <strong className="m-amount">{money(inv.total_amount)}</strong>
              {inv.state === 'POSTED' && <span className={inv.payment_status === 'paid' ? 'm-pill m-pill-ok' : 'm-pill m-pill-warn'}>{PAYMENT_STATUS_LABELS[inv.payment_status] || inv.payment_status}</span>}
            </span>
          </Link>
        </li>)}
      </ul>}
    </>}
  </section>
}
