import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { apiErrorMessage, apiForbiddenMessage } from '../api/client'
import { useToast } from '../components/Toast'
import {
  balanceLabel,
  createSupplierPayment,
  exportSupplierStatement,
  fetchSupplierLedger,
  PAYMENT_MODES,
  reverseSupplierPayment,
} from '../api/supplierLedger'
import StatusMessage from '../components/StatusMessage'
import StockBillLogo from '../components/StockBillLogo'
import { Field, Icon, Spinner, StatusBadge } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { dateNotFuture, positiveNumber } from '../utils/validators'
import { formatDate } from '../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` }

// 2026-09-12 -> 12-09-2026
function today() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const EMPTY_PAYMENT = { amount: '', payment_date: '', mode: 'BANK_TRANSFER', reference: '', notes: '' }

function BalanceText({ balance }) {
  const label = balanceLabel(balance)
  if (label === 'Settled') return <span>{money(0)} (Settled)</span>
  return <span>{money(Math.abs(Number(balance)))} {label}</span>
}

export default function SupplierLedgerPage() {
  const { id } = useParams()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [ledger, setLedger] = useState(null)
  const [error, setError] = useState('')
  const toast = useToast()
  // Blocking errors: prominent toast first, inline message kept as a fallback.
  function showError(message) { setError(message); toast.error(message) }
  const [payErrors, setPayErrors] = useState({})
  const [reverseErrors, setReverseErrors] = useState({})
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [payment, setPayment] = useState({ ...EMPTY_PAYMENT, payment_date: today() })
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [reversing, setReversing] = useState(null) // { id, amount, reason }

  const load = useCallback(async (range = {}) => {
    setError('')
    try {
      setLedger(await fetchSupplierLedger(id, range))
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }, [id])

  useEffect(() => {
    let active = true
    fetchSupplierLedger(id)
      .then((data) => { if (active) setLedger(data) })
      .catch((err) => { if (active) setError(apiErrorMessage(err)) })
    return () => { active = false }
  }, [id])

  async function recordPayment(event) {
    event.preventDefault()
    const problems = {}
    if (!(Number(payment.amount) > 0)) problems.amount = payment.amount === '' ? 'Enter the payment amount' : (positiveNumber(payment.amount) || 'Enter a payment amount greater than zero.')
    const dateProblem = dateNotFuture(payment.payment_date)
    if (dateProblem) problems.payment_date = dateProblem
    setPayErrors(problems)
    if (problems.amount) { showError('Enter a payment amount greater than zero.'); document.getElementById('payment-amount')?.focus(); return }
    if (problems.payment_date) { document.getElementById('payment-date')?.focus(); return }
    setBusy(true)
    setError('')
    try {
      await createSupplierPayment({
        supplier: Number(id),
        amount: payment.amount,
        payment_date: payment.payment_date || today(),
        mode: payment.mode,
        reference: payment.reference.trim(),
        notes: payment.notes.trim(),
      })
      setPayment({ ...EMPTY_PAYMENT, payment_date: today() })
      toast.success('Payment recorded.')
      await load({ from, to })
    } catch (err) {
      showError(apiErrorMessage(err, { action: 'recording payment' }))
    } finally {
      setBusy(false)
    }
  }

  async function confirmReversal() {
    const problems = {}
    if (!reversing?.reason?.trim()) problems.reason = 'A reversal reason is required.'
    if (!(Number(reversing?.amount) > 0)) problems.amount = 'Enter an amount greater than zero.'
    setReverseErrors(problems)
    if (problems.reason) { showError('A reversal reason is required.'); document.getElementById('reversal-reason')?.focus(); return }
    if (problems.amount) { document.getElementById('reversal-amount')?.focus(); return }
    setBusy(true)
    setError('')
    try {
      await reverseSupplierPayment(reversing.id, { amount: reversing.amount, reason: reversing.reason.trim() })
      setReversing(null)
      toast.success('Payment reversed.')
      await load({ from, to })
    } catch (err) {
      showError(err.response?.status === 403 ? apiForbiddenMessage(err, 'reverse supplier payments') : apiErrorMessage(err, { action: 'reversing payment' }))
    } finally {
      setBusy(false)
    }
  }

  async function exportStatement() {
    setExporting(true)
    setError('')
    try {
      await exportSupplierStatement(id, { from, to })
      toast.success('Statement exported.')
    } catch (err) {
      toast.error(apiErrorMessage(err, { action: 'exporting statement' }))
    } finally {
      setExporting(false)
    }
  }

  if (error && !ledger) return <section className="page-section"><StatusMessage>{error}</StatusMessage><Link className="btn btn-ghost" to={`/suppliers/${id}`}><Icon name="arrow-left" /> Back to supplier</Link></section>
  if (!ledger) return <section className="page-section"><div className="empty-state"><Spinner label="Loading supplier ledger..." /></div></section>

  const supplier = ledger.supplier || {}

  return <section className="page-section invoice-detail-page">
    <div className="detail-toolbar no-print">
      <Link className="btn btn-ghost" to={`/suppliers/${id}`}><Icon name="arrow-left" /> {supplier.name || 'Supplier'}</Link>
      <div className="detail-actions">
        <button type="button" className="btn btn-ghost" onClick={() => window.print()}><Icon name="print" /> Print statement</button>
        <button type="button" className="btn btn-secondary" onClick={exportStatement} disabled={exporting} aria-busy={exporting || undefined}><Icon name="download" /> {exporting ? 'Exporting...' : 'Export (Excel)'}</button>
      </div>
    </div>
    <StatusMessage>{error}</StatusMessage>

    <form className="record-form no-print" onSubmit={recordPayment} noValidate>
      <div className="form-heading"><div><p className="eyebrow">Accounts payable</p><h2>Record payment to supplier</h2></div></div>
      <div className="form-grid">
        <Field label="Amount (₹)" required error={payErrors.amount}>
          <input id="payment-amount" type="number" min="0.01" step="0.01" value={payment.amount} onChange={(e) => { setPayment({ ...payment, amount: e.target.value }); if (payErrors.amount) setPayErrors((c) => ({ ...c, amount: '' })) }} placeholder="e.g. 25000.00" aria-label="Payment amount" />
        </Field>
        <Field label="Date" required error={payErrors.payment_date}>
          <input id="payment-date" type="date" value={payment.payment_date} onChange={(e) => { setPayment({ ...payment, payment_date: e.target.value }); if (payErrors.payment_date) setPayErrors((c) => ({ ...c, payment_date: '' })) }} aria-label="Payment date" />
        </Field>
        <Field label="Mode">
          <select value={payment.mode} onChange={(e) => setPayment({ ...payment, mode: e.target.value })} aria-label="Payment mode">
            {PAYMENT_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </Field>
        <Field label="Reference">
          <input value={payment.reference} onChange={(e) => setPayment({ ...payment, reference: e.target.value })} placeholder="UTR / cheque / UPI ref" aria-label="Payment reference" />
        </Field>
        <Field label="Notes" className="form-span-all">
          <input value={payment.notes} onChange={(e) => setPayment({ ...payment, notes: e.target.value })} placeholder="Optional note, e.g. part payment for PI/26-27/000012" aria-label="Payment notes" />
        </Field>
      </div>
      <p className="field-help">Round-figure advances are fine: they are drawn down by later purchases. Payments are append-only; an admin can reverse one.</p>
      <div className="form-actions"><button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined}><Icon name="check" /> {busy ? 'Saving...' : 'Record payment'}</button></div>
    </form>

    {reversing && <div className="record-form no-print">
      <div className="form-heading"><div><p className="eyebrow">Reversal</p><h2>Reverse payment</h2></div></div>
      <div className="form-grid form-grid-2">
        <Field label="Amount (₹)" required error={reverseErrors.amount}>
          <input id="reversal-amount" type="number" min="0.01" step="0.01" value={reversing.amount} onChange={(e) => setReversing({ ...reversing, amount: e.target.value })} placeholder="e.g. 5000.00" aria-label="Reversal amount" />
        </Field>
        <Field label="Reason" required error={reverseErrors.reason}>
          <input id="reversal-reason" value={reversing.reason} onChange={(e) => { setReversing({ ...reversing, reason: e.target.value }); if (reverseErrors.reason) setReverseErrors((c) => ({ ...c, reason: '' })) }} placeholder="Why is this payment being reversed?" aria-label="Reversal reason" />
        </Field>
      </div>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => { setReversing(null); setReverseErrors({}) }}>Keep payment</button>
        <button type="button" className="btn btn-danger" onClick={confirmReversal} disabled={busy} aria-busy={busy || undefined}>Reverse payment</button>
      </div>
    </div>}

    <div className="ledger-filters no-print">
      <label className="filter-field">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" /></label>
      <label className="filter-field">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" /></label>
      <div className="inline-actions">
        <button type="button" className="btn btn-secondary" onClick={() => load({ from, to })}>Apply</button>
        {(from || to) && <button type="button" className="btn btn-ghost" onClick={() => { setFrom(''); setTo(''); load() }}>Clear</button>}
      </div>
    </div>

    <div className="print-sheet">
      <div className="invoice-detail-head">
        <div>
          <p className="eyebrow">{ledger.business?.business_name || 'Divya Enterprises'} / Supplier statement</p>
          <h1>{supplier.name}</h1>
          <p>{[supplier.gstin || 'GSTIN not recorded', supplier.contact_info].filter(Boolean).join(' · ')}</p>
          {supplier.address && <p>{supplier.address}</p>}
        </div>
        <div className="detail-status">
          <StatusBadge status={balanceLabel(ledger.closing_balance) === 'Payable' ? 'PENDING' : balanceLabel(ledger.closing_balance) === 'Advance' ? 'IN_TRANSIT' : 'PAID'} label={balanceLabel(ledger.closing_balance)} />
          <strong data-testid="closing-balance"><BalanceText balance={ledger.closing_balance} /></strong>
          <span className="detail-status-line">{formatDate(ledger.from) || 'Start'} → {formatDate(ledger.to) || 'Today'}</span>
        </div>
      </div>
      {/* Scrolls inside the card on narrow screens so every column, Reverse included, stays reachable. */}
      <div className="ledger-table-scroll" data-testid="ledger-table-scroll">
      <table className="data-table detail-table ledger-table">
        <thead>
          <tr><th>Date</th><th>Type</th><th>Reference</th><th className="col-amount">Debit (paid / returned)</th><th className="col-amount">Credit (purchased)</th><th className="col-amount">Balance</th><th className="no-print"><span className="sr-only">Actions</span></th></tr>
        </thead>
        <tbody>
          {(ledger.from && Number(ledger.opening_balance) !== 0) && (
            <tr><td className="col-nowrap">{formatDate(ledger.from)}</td><td>Brought forward</td><td>Balance before {formatDate(ledger.from)}</td><td /><td /><td className="col-amount"><BalanceText balance={ledger.opening_balance} /></td><td className="no-print" /></tr>
          )}
          {(ledger.entries || []).map((entry, index) => (
            <tr key={`${entry.kind}-${entry.id}-${index}`} data-testid="ledger-row">
              <td className="col-nowrap">{formatDate(entry.date)}</td>
              <td>{entry.type_label}</td>
              <td>{entry.reference}{entry.mode_label ? ` · ${entry.mode_label}` : ''}</td>
              <td className="col-amount">{entry.debit != null ? money(entry.debit) : ''}</td>
              <td className="col-amount">{entry.credit != null ? money(entry.credit) : ''}</td>
              <td className="col-amount"><BalanceText balance={entry.balance} /></td>
              <td className="no-print">
                {isAdmin && entry.kind === 'payment' && Number(entry.reversible_amount) > 0 && (
                  <button type="button" className="btn btn-link btn-sm btn-link-danger" onClick={() => setReversing({ id: entry.id, amount: entry.reversible_amount, reason: '' })}>Reverse</button>
                )}
              </td>
            </tr>
          ))}
          {!(ledger.entries || []).length && <tr><td colSpan={7} className="empty-state">No entries in this period.</td></tr>}
        </tbody>
      </table>
      </div>
      <div className="detail-total">
        <span>Total purchased {money(ledger.total_credit)} · Total paid / returned {money(ledger.total_debit)}</span>
        <strong>Closing: <BalanceText balance={ledger.closing_balance} /></strong>
      </div>
      <p className="field-help">Balance above zero is Payable (owed to the supplier); below zero is an Advance (paid ahead).</p>
      <div className="statement-print-brand">
        <span>Generated with</span>
        <StockBillLogo iconSize={16} textSize={12} />
      </div>
    </div>
  </section>
}
