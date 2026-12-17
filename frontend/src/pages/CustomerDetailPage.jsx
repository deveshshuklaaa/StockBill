import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { apiErrorMessage, apiForbiddenMessage } from '../api/client'
import {
  fetchCustomer,
  fetchCustomerReport,
  fetchCustomerMRPPricing,
  saveCustomerMRPPricing,
  deleteCustomerMRPPricing,
  exportCustomerStatement,
  recordPayment,
  reversePayment,
} from '../api/customers'
import CustomerStatementPrintDocument from '../components/CustomerStatementPrintDocument'
import StatusMessage from '../components/StatusMessage'
import { startOfFinancialYear, today } from '../components/ReportsShared'
import { useToast } from '../components/Toast'
import { ConfirmDialog, EmptyState, Field, Icon, Spinner, StatusBadge } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { mapFieldErrors } from '../utils/formErrors'
import { invoiceLabel } from '../utils/format'
import { maxDecimals, nonNegativeNumber, positiveNumber, required, validateForm, dateRangeErrors } from '../utils/validators'

// Admin-only; lazy so Recharts never loads for staff.
const CustomerInsightsPanel = lazy(() => import('../components/analytics/customer-panel/CustomerInsightsPanel'))
const CreditRiskPanel = lazy(() => import('../components/analytics/credit-risk/CreditRiskPanel'))

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// Invoice payment status as StatusBadge input (the API sends paid / credit / partially_paid).
const PAYMENT_STATUS = {
  paid: { status: 'PAID', label: 'Paid' },
  credit: { status: 'UNPAID', label: 'Unpaid' },
  partially_paid: { status: 'PARTIAL', label: 'Part paid' },
}

const PAYMENT_METHODS = [
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['bank', 'Bank Transfer'],
  ['card', 'Card'],
  ['cheque', 'Cheque'],
]

const STATEMENT_TYPE_LABELS = {
  OPENING: 'Opening Balance',
  INVOICE: 'Invoice',
  PAYMENT: 'Payment',
  PAYMENT_REVERSAL: 'Payment Reversal',
  CREDIT_NOTE: 'Credit Note',
  DEBIT_NOTE: 'Debit Note',
}

const amountAbove = (message) => (value) => (!value || Number(value) <= 0 ? message : null)
const PAYMENT_RULES = { amount: [amountAbove('Enter a payment amount greater than zero.'), maxDecimals(2)] }
const REVERSAL_RULES = {
  amount: [amountAbove('Enter a reversal amount greater than zero.'), maxDecimals(2)],
  reason: [(value) => (String(value ?? '').trim() ? null : 'Enter a reversal reason.')],
}
const SLAB_RULES = {
  mrp: [required, positiveNumber, maxDecimals(2)],
  rate: [required, nonNegativeNumber, maxDecimals(2)],
}

export default function CustomerDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [customer, setCustomer] = useState(null)
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Statement period defaults to the current financial year (1 April to today).
  const [statementFrom, setStatementFrom] = useState(() => startOfFinancialYear())
  const [statementTo, setStatementTo] = useState(today())
  const [rangeTouched, setRangeTouched] = useState({ from: false, to: false })
  const [printingStatement, setPrintingStatement] = useState(false)
  const [exportingStatement, setExportingStatement] = useState(false)

  const [showPaymentForm, setShowPaymentForm] = useState(false)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('cash')
  const [paymentReference, setPaymentReference] = useState('')
  const [paymentNotes, setPaymentNotes] = useState('')
  const [paymentInvoice, setPaymentInvoice] = useState('')
  const [paymentErrors, setPaymentErrors] = useState({})
  const [reversingId, setReversingId] = useState(null)
  const [reversalAmount, setReversalAmount] = useState('')
  const [reversalReason, setReversalReason] = useState('')
  const [reversalErrors, setReversalErrors] = useState({})

  // Customer MRP Pricing State
  const [pricingData, setPricingData] = useState({ pricing: [], available_mrps: [] })
  const [pricingDrafts, setPricingDrafts] = useState({})
  const [pricingSaving, setPricingSaving] = useState({})
  const [showAddCustomSlab, setShowAddCustomSlab] = useState(false)
  const [customMrp, setCustomMrp] = useState('')
  const [customRate, setCustomRate] = useState('')
  const [slabErrors, setSlabErrors] = useState({})

  useEffect(() => {
    let cancelled = false
    setCustomer(null); setReport(null); setError(''); setShowPaymentForm(false)
    fetchCustomer(id)
      .then((data) => { if (!cancelled) setCustomer(data) })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })

    fetchCustomerMRPPricing(id)
      .then((data) => {
        if (cancelled) return
        setPricingData(data)
        const drafts = {}
        data.pricing.forEach((p) => {
          drafts[String(p.mrp)] = p.rate_per_piece
        })
        setPricingDrafts(drafts)
      })
      .catch(() => {})

    return () => { cancelled = true }
  }, [id])

  // The account statement follows the date filter; invoices, payments and
  // the outstanding balance in the same response stay all-time. An invalid
  // range (From after To, or a future day) is flagged and not sent.
  const statementRangeErrors = dateRangeErrors(statementFrom, statementTo)
  const statementRangeInvalid = Object.keys(statementRangeErrors).length > 0
  useEffect(() => {
    if (statementRangeInvalid) return undefined
    let cancelled = false
    fetchCustomerReport(id, { from: statementFrom, to: statementTo })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
    return () => { cancelled = true }
  }, [id, statementFrom, statementTo, statementRangeInvalid])

  function goBack() {
    // location.key is 'default' when this page is the first entry of the
    // app's history (opened directly or in a new tab): there is nothing in
    // the app to go back to, so fall back to the customers list.
    if (window.history.length <= 1 || location.key === 'default') navigate('/customers')
    else navigate(-1)
  }

  async function refreshPricing() {
    try {
      const data = await fetchCustomerMRPPricing(id)
      setPricingData(data)
      const drafts = {}
      data.pricing.forEach((p) => {
        drafts[String(p.mrp)] = p.rate_per_piece
      })
      setPricingDrafts(drafts)
    } catch (err) {
      toast.error(apiErrorMessage(err))
    }
  }

  async function savePricingSlab(mrp, rateValue) {
    if (rateValue === undefined || rateValue === '' || Number(rateValue) < 0) {
      toast.error(`Please enter a valid non-negative rate for MRP ₹${mrp}.`)
      return false
    }
    setPricingSaving((prev) => ({ ...prev, [mrp]: true }))
    try {
      await saveCustomerMRPPricing(id, {
        mrp: Number(mrp),
        rate_per_piece: Number(rateValue),
      })
      toast.success(`Saved rate ₹${rateValue}/pc for MRP ₹${mrp}.`)
      await refreshPricing()
      return true
    } catch (err) {
      toast.error(apiErrorMessage(err))
      return false
    } finally {
      setPricingSaving((prev) => ({ ...prev, [mrp]: false }))
    }
  }

  async function removePricingSlab(pricingId, mrp) {
    setPricingSaving((prev) => ({ ...prev, [mrp]: true }))
    try {
      await deleteCustomerMRPPricing(id, pricingId)
      toast.success(`Removed pricing for MRP ₹${mrp}.`)
      await refreshPricing()
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally {
      setPricingSaving((prev) => ({ ...prev, [mrp]: false }))
    }
  }

  async function addCustomSlab(e) {
    e.preventDefault()
    const found = validateForm({ mrp: customMrp, rate: customRate }, SLAB_RULES)
    if (Object.keys(found).length > 0) { setSlabErrors(found); return }
    setSlabErrors({})
    const saved = await savePricingSlab(customMrp, customRate)
    if (!saved) return
    setCustomMrp('')
    setCustomRate('')
    setShowAddCustomSlab(false)
  }

  async function refreshReport() {
    try {
      const data = await fetchCustomerReport(id, { from: statementFrom, to: statementTo })
      setReport(data)
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  async function submitPayment(event) {
    event.preventDefault()
    const found = validateForm({ amount: paymentAmount }, PAYMENT_RULES)
    if (Object.keys(found).length > 0) { setPaymentErrors(found); return }
    setPaymentErrors({})
    setBusy(true); setError('')
    try {
      await recordPayment({
        customer: Number(id),
        invoice: paymentInvoice ? Number(paymentInvoice) : null,
        amount: paymentAmount,
        paymentMethod,
        referenceNumber: paymentReference.trim(),
        notes: paymentNotes.trim(),
      })
      toast.success(`Payment of ₹${paymentAmount} recorded.`)
      setShowPaymentForm(false)
      setPaymentAmount(''); setPaymentReference(''); setPaymentNotes(''); setPaymentInvoice('')
      await refreshReport()
    } catch (err) {
      const { fieldErrors, nonFieldError } = mapFieldErrors(err)
      if (fieldErrors.amount) setPaymentErrors({ amount: fieldErrors.amount })
      const message = nonFieldError || (fieldErrors.amount ? '' : apiErrorMessage(err))
      if (message) { setError(message); toast.error(message) }
    } finally { setBusy(false) }
  }

  // Mount the statement document, print it, then unmount so a plain Ctrl+P
  // on this page is not hijacked by the statement layout.
  useEffect(() => {
    if (!printingStatement) return undefined
    const done = () => setPrintingStatement(false)
    window.addEventListener('afterprint', done)
    window.print()
    done()
    return () => window.removeEventListener('afterprint', done)
  }, [printingStatement])

  async function exportStatement() {
    setExportingStatement(true)
    try {
      await exportCustomerStatement(id, { from: statementFrom, to: statementTo })
      toast.success('Statement exported.')
    } catch (err) {
      toast.error(apiErrorMessage(err, { action: 'exporting statement' }))
    } finally {
      setExportingStatement(false)
    }
  }

  async function submitReversal() {
    const found = validateForm({ amount: reversalAmount, reason: reversalReason }, REVERSAL_RULES)
    if (Object.keys(found).length > 0) { setReversalErrors(found); return }
    setReversalErrors({})
    setBusy(true); setError('')
    try {
      await reversePayment(reversingId, reversalAmount, reversalReason.trim())
      toast.success('Payment reversed.')
      setReversingId(null); setReversalAmount(''); setReversalReason('')
      await refreshReport()
    } catch (err) {
      const message = apiForbiddenMessage(err, 'reverse payments', 'reversing payment')
      setError(message)
      toast.error(message)
    } finally { setBusy(false) }
  }

  if (error && !customer) return <section className="page-section"><StatusMessage>{error}</StatusMessage><Link className="btn btn-ghost" to="/customers"><Icon name="arrow-left" size={16} /> Back to customers</Link></section>
  if (!customer) return <section className="page-section"><div className="report-loading"><Spinner label="Loading customer..." /></div></section>

  const invoices = report?.invoices || []
  const payments = report?.payments || []
  const statement = report?.statement || []
  // A dated statement always opens with the brought-forward balance row.
  const hasBroughtForward = Boolean(report?.statement_from)
  const outstanding = report ? report.outstanding_balance : customer.outstanding_balance
  const availableCredit = report ? report.available_credit : customer.available_credit
  const openInvoices = invoices.filter((invoice) => invoice.state === 'POSTED' && invoice.payment_status !== 'paid')
  const shownRangeError = (key) => (rangeTouched[key] ? statementRangeErrors[key] : undefined)

  return <section className="page-section invoice-detail-page">
    <header className="detail-toolbar">
      <button type="button" className="btn btn-ghost" onClick={goBack}><Icon name="arrow-left" size={16} /> Back</button>
      <div className="detail-actions">
        <button type="button" className="btn btn-ghost" onClick={() => setPrintingStatement(true)} disabled={!report || statementRangeInvalid}><Icon name="print" size={16} /> Print statement</button>
        <button type="button" className="btn btn-secondary" onClick={exportStatement} disabled={exportingStatement || statementRangeInvalid} aria-busy={exportingStatement || undefined}><Icon name="download" size={16} /> {exportingStatement ? 'Exporting...' : 'Export (Excel)'}</button>
        <button type="button" className="btn btn-primary" onClick={() => setShowPaymentForm((v) => !v)} disabled={busy}><Icon name={showPaymentForm ? 'x' : 'plus'} size={16} /> {showPaymentForm ? 'Close payment form' : 'Record payment'}</button>
      </div>
    </header>
    <StatusMessage>{error}</StatusMessage>

    {showPaymentForm && <form className="record-form" onSubmit={submitPayment} noValidate>
      <div className="form-heading"><div><p className="eyebrow">Receipt</p><h2>Record payment for {customer.name}</h2></div></div>
      <p className="field-help detail-note">Payments are append-only. A mistake requires a reversal; records are never edited or deleted.</p>
      <p className="form-note"><span className="field-required" aria-hidden="true">*</span> Required fields</p>
      <div className="form-grid">
        <Field label="Amount" required error={paymentErrors.amount}>
          <input type="number" inputMode="decimal" min="0.01" step="0.01" value={paymentAmount} onChange={(e) => { setPaymentAmount(e.target.value); if (paymentErrors.amount) setPaymentErrors({}) }} placeholder="e.g. 5000" />
        </Field>
        <Field label="Payment method">
          <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>{PAYMENT_METHODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        </Field>
        <Field label="Reference number">
          <input value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} placeholder="UPI ref / cheque no (optional)" />
        </Field>
        <Field label="Against invoice">
          <select value={paymentInvoice} onChange={(e) => setPaymentInvoice(e.target.value)}>
            <option value="">Customer account (no specific invoice)</option>
            {openInvoices.map((invoice) => <option key={invoice.id} value={invoice.id}>{invoiceLabel(invoice)} · {money(invoice.total_amount)}</option>)}
          </select>
        </Field>
        <Field label="Notes" className="span-full">
          <textarea rows={2} value={paymentNotes} onChange={(e) => setPaymentNotes(e.target.value)} placeholder="Optional note" />
        </Field>
      </div>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => setShowPaymentForm(false)}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined}><Icon name="save" size={16} /> {busy ? 'Saving...' : 'Save payment'}</button>
      </div>
    </form>}

    {reversingId && isAdmin && <ConfirmDialog
      title={`Reverse payment #${reversingId}`}
      body="The original payment stays in history; the reversal restores what the customer owes and is audited."
      tone="danger"
      cancelLabel="Keep payment"
      confirmLabel={busy ? 'Reversing...' : 'Reverse payment'}
      busy={busy}
      onCancel={() => { setReversingId(null); setReversalAmount(''); setReversalReason(''); setReversalErrors({}) }}
      onConfirm={submitReversal}
    >
      <Field label="Reversal amount" required error={reversalErrors.amount}>
        <input type="number" inputMode="decimal" min="0.01" step="0.01" value={reversalAmount} onChange={(e) => setReversalAmount(e.target.value)} aria-label="Reversal amount" placeholder="e.g. 500" />
      </Field>
      <Field label="Reason" required error={reversalErrors.reason}>
        <input value={reversalReason} onChange={(e) => setReversalReason(e.target.value)} placeholder="Why is this payment being reversed?" aria-label="Reversal reason" />
      </Field>
    </ConfirmDialog>}

    <div className="print-sheet">
      <div className="invoice-detail-head">
        <div>
          <p className="eyebrow">Customer account</p>
          <h1>{customer.name}</h1>
          <p>{customer.customer_type}{customer.is_regular ? ' · Regular' : ''}{customer.is_active ? '' : ' · ARCHIVED'}</p>
        </div>
        <div className="detail-status">
          <StatusBadge status={customer.is_active ? 'ACTIVE' : 'ARCHIVED'} />
        </div>
      </div>

      <div className="detail-parties">
        <div>
          <span>Contact</span>
          <strong>{customer.contact_info || '—'}</strong>
          <span>{customer.billing_address || ''}</span>
          <span>{customer.state}{customer.state_code ? ` (${customer.state_code})` : ''}{customer.pincode ? ` · ${customer.pincode}` : ''}</span>
        </div>
        <div>
          <span>GST</span>
          <strong>{customer.gstin || 'Unregistered'}</strong>
          <span>{customer.gst_registration_type}</span>
        </div>
        <div>
          <span>Credit</span>
          <strong>Limit {Number(customer.credit_limit) > 0 ? money(customer.credit_limit) : '—'}</strong>
          <span>Outstanding <b className={Number(outstanding) > 0 ? 'balance due' : ''}>{money(outstanding)}</b></span>
          <span>Available {Number(customer.credit_limit) > 0 ? money(availableCredit) : '—'}</span>
        </div>
      </div>

      {/* Admin-only Insights; lazy so Recharts never loads for staff; hidden when printing. */}
      {isAdmin && <div className="no-print"><Suspense fallback={null}><CustomerInsightsPanel key={id} customerId={id} /></Suspense></div>}
      {isAdmin && <div className="no-print"><Suspense fallback={null}><CreditRiskPanel key={id} customerId={id} /></Suspense></div>}

      {/* Customer-wise MRP Pricing Section */}
      <div className="customer-pricing-section" id="customer-pricing">
        <div className="pricing-head">
          <div>
            <p className="eyebrow">Selling Rates</p>
            <h2>Customer MRP Pricing</h2>
          </div>
          {isAdmin && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowAddCustomSlab((v) => !v)}
              id="btn-add-custom-mrp"
            >
              <Icon name={showAddCustomSlab ? 'x' : 'plus'} size={14} /> {showAddCustomSlab ? 'Cancel' : 'Add Custom MRP'}
            </button>
          )}
        </div>

        <p className="pricing-note">
          Fixed selling rate per MRP slab for this customer. <strong>Rate is per piece/base unit.</strong> All products with the matching MRP will automatically receive this rate on new invoices.
        </p>

        {showAddCustomSlab && isAdmin && (
          <form className="pricing-add" onSubmit={addCustomSlab} noValidate aria-label="Add custom MRP slab">
            <Field label="MRP (₹)" required error={slabErrors.mrp}>
              <input type="number" inputMode="decimal" step="0.01" min="0.01" placeholder="e.g. 25.00" value={customMrp} onChange={(e) => setCustomMrp(e.target.value)} />
            </Field>
            <Field label="Rate / Piece (₹)" required error={slabErrors.rate}>
              <input type="number" inputMode="decimal" step="0.01" min="0" placeholder="e.g. 18.00" value={customRate} onChange={(e) => setCustomRate(e.target.value)} />
            </Field>
            <button type="submit" className="btn btn-primary">
              <Icon name="plus" size={16} /> Add Slab
            </button>
          </form>
        )}

        {/* Pricing Slabs Table */}
        {(() => {
          // Merge available MRPs from catalogue with any existing configured MRPs
          const configuredMap = new Map()
          pricingData.pricing.forEach((p) => {
            configuredMap.set(Number(p.mrp).toFixed(2), p)
          })

          const allMrpSet = new Set(
            (pricingData.available_mrps || []).map((m) => Number(m).toFixed(2))
          )
          pricingData.pricing.forEach((p) => {
            allMrpSet.add(Number(p.mrp).toFixed(2))
          })

          const sortedMrps = Array.from(allMrpSet).sort((a, b) => Number(a) - Number(b))

          if (sortedMrps.length === 0) {
            return <EmptyState icon="rupee" title="No active MRP slabs found in catalogue." />
          }

          return (
            <div className="table-scroll pricing-table-frame">
              <table>
                <thead>
                  <tr>
                    <th>MRP</th>
                    <th>Rate / Piece (₹)</th>
                    <th>Status</th>
                    {isAdmin && <th className="num">Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {sortedMrps.map((mrpStr) => {
                    const existing = configuredMap.get(mrpStr)
                    const draftRate =
                      pricingDrafts[mrpStr] !== undefined
                        ? pricingDrafts[mrpStr]
                        : existing?.rate_per_piece || ''
                    const isSaving = Boolean(pricingSaving[mrpStr])
                    const isConfigured = Boolean(existing && existing.is_active)

                    return (
                      <tr key={mrpStr}>
                        <td>
                          <strong>₹{Number(mrpStr).toFixed(2)}</strong>
                        </td>
                        <td>
                          {isAdmin ? (
                            <div className="pricing-rate">
                              <span>₹</span>
                              <input
                                type="number"
                                inputMode="decimal"
                                step="0.01"
                                min="0.00"
                                value={draftRate}
                                onChange={(e) =>
                                  setPricingDrafts((prev) => ({
                                    ...prev,
                                    [mrpStr]: e.target.value,
                                  }))
                                }
                                placeholder="e.g. 7.00"
                                aria-label={`Rate for MRP ₹${mrpStr}`}
                              />
                              <span className="pricing-unit">/ pc</span>
                            </div>
                          ) : (
                            <span>
                              {isConfigured ? (
                                <strong>₹{Number(existing.rate_per_piece).toFixed(2)} / pc</strong>
                              ) : (
                                <span className="cell-muted">Not configured</span>
                              )}
                            </span>
                          )}
                        </td>
                        <td>
                          {isConfigured ? (
                            <StatusBadge status="ACTIVE" label="Configured" />
                          ) : existing && !existing.is_active ? (
                            <StatusBadge status="INACTIVE" label="Inactive" />
                          ) : (
                            <StatusBadge status="DRAFT" label="Not Set" />
                          )}
                        </td>
                        {isAdmin && (
                          <td>
                            <div className="row-actions-end">
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={isSaving}
                                aria-busy={isSaving || undefined}
                                onClick={() => savePricingSlab(mrpStr, draftRate)}
                                id={`btn-save-pricing-${mrpStr}`}
                              >
                                <Icon name="save" size={14} /> {isSaving ? 'Saving...' : existing ? 'Update' : 'Save'}
                              </button>
                              {existing && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm is-danger"
                                  disabled={isSaving}
                                  onClick={() => removePricingSlab(existing.id, mrpStr)}
                                  id={`btn-remove-pricing-${mrpStr}`}
                                >
                                  <Icon name="trash" size={14} /> Remove
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )
        })()}
      </div>

      <p className="eyebrow section-eyebrow">Invoices</p>
      {invoices.length === 0 ? <EmptyState icon="receipt" title="No invoices for this customer yet." /> : <div className="table-scroll"><table>
        <thead><tr><th>Invoice</th><th>Date</th><th>Payment</th><th>Payment status</th><th className="num">Total</th><th>State</th><th aria-label="Actions" /></tr></thead>
        <tbody>{invoices.map((invoice) => {
          const payStatus = PAYMENT_STATUS[invoice.payment_status]
          return <tr key={invoice.id} className={invoice.state === 'CANCELLED' ? 'archived-row' : ''}>
            <td><strong>{invoiceLabel(invoice)}</strong></td>
            <td>{invoice.invoice_date}</td>
            <td><span className="type-chip">{invoice.payment_type}</span></td>
            <td><StatusBadge status={payStatus?.status ?? invoice.payment_status} label={payStatus?.label} /></td>
            <td className="num"><strong>{money(invoice.total_amount)}</strong></td>
            <td><StatusBadge status={invoice.state} /></td>
            <td><Link className="btn btn-ghost btn-sm" to={`/invoices/${invoice.id}`}><Icon name="eye" size={14} /> View</Link></td>
          </tr>
        })}</tbody>
      </table></div>}

      <p className="eyebrow section-eyebrow">Payments</p>
      {payments.length === 0 ? <EmptyState icon="rupee" title="No payments recorded for this customer yet." /> : <div className="table-scroll"><table>
        <thead><tr><th>Date</th><th>Invoice</th><th className="num">Amount</th><th className="num">Reversed</th><th className="num">Net</th><th>Notes</th>{isAdmin && <th aria-label="Actions" />}</tr></thead>
        <tbody>{payments.map((payment) => {
          const net = Number(payment.amount) - Number(payment.reversed_amount)
          return <tr key={payment.id}>
            <td>{payment.payment_date}</td>
            <td>{payment.invoice_number ? <Link className="btn btn-link btn-sm" to={`/invoices/${payment.invoice_id}`}>{payment.invoice_number}</Link> : 'On account'}</td>
            <td className="num"><strong>{money(payment.amount)}</strong></td>
            <td className="num">{Number(payment.reversed_amount) > 0 ? <span className="cell-danger">{money(payment.reversed_amount)}</span> : '—'}</td>
            <td className="num stock-value">{money(net)}</td>
            <td>{payment.notes || '—'}</td>
            {isAdmin && <td>{Number(payment.reversed_amount) < Number(payment.amount) && <button type="button" className="btn btn-ghost btn-sm is-danger" onClick={() => { setReversingId(payment.id); setReversalAmount(''); setReversalReason(''); setReversalErrors({}) }}><Icon name="refresh" size={14} /> Reverse</button>}</td>}
          </tr>
        })}</tbody>
      </table></div>}

      <p className="eyebrow section-eyebrow">Account statement</p>
      <div className="report-filters statement-filters" role="group" aria-label="Statement period">
        <Field label="From" error={shownRangeError('from')} className="report-field">
          <input type="date" value={statementFrom} max={statementTo && statementTo < today() ? statementTo : today()} onChange={(e) => setStatementFrom(e.target.value)} onBlur={() => setRangeTouched((c) => ({ ...c, from: true }))} aria-label="Statement from date" />
        </Field>
        <Field label="To" error={shownRangeError('to')} className="report-field">
          <input type="date" value={statementTo} min={statementFrom || undefined} max={today()} onChange={(e) => setStatementTo(e.target.value)} onBlur={() => setRangeTouched((c) => ({ ...c, to: true }))} aria-label="Statement to date" />
        </Field>
      </div>
      {statement.length === 0 && !hasBroughtForward ? <EmptyState icon="file" title={report?.statement_from ? 'No transactions in this period.' : 'No transactions yet.'} /> : <div className="table-scroll"><table>
        <thead><tr><th>Date</th><th>Reference</th><th>Type</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
        <tbody>{hasBroughtForward && <tr className="brought-forward-row">
          <td>{report.statement_from}</td>
          <td><strong>Balance of earlier entries</strong></td>
          <td><span className="type-chip">Brought forward</span></td>
          <td className="num stock-value">—</td>
          <td className="num stock-value">—</td>
          <td className="num"><strong className="balance due">{money(report.statement_opening_balance)}</strong></td>
        </tr>}
        {statement.length === 0 && <tr><td colSpan={6}><EmptyState icon="file" title="No transactions in this period." /></td></tr>}
        {statement.map((row, index) => <tr key={index} className={row.type === 'PAYMENT_REVERSAL' || row.type === 'DEBIT_NOTE' ? 'archived-row' : ''}>
          <td>{row.date || '—'}</td>
          <td><strong>{row.reference}</strong></td>
          <td><span className="type-chip">{STATEMENT_TYPE_LABELS[row.type] || row.type}</span></td>
          <td className="num stock-value">{row.debit != null ? money(row.debit) : '—'}</td>
          <td className="num stock-value">{row.credit != null ? money(row.credit) : '—'}</td>
          <td className="num"><strong className="balance due">{money(row.balance)}</strong></td>
        </tr>)}</tbody>
      </table></div>}
      {(statement.length > 0 || hasBroughtForward) && <div className="detail-total">
        <span>{report.statement_to ? `Balance as of ${report.statement_to}` : 'Closing balance'} {money(report.statement_closing_balance)}</span>
        <strong>{money(outstanding)} outstanding</strong>
      </div>}
    </div>
    {printingStatement && report && <CustomerStatementPrintDocument customer={customer} report={report} />}
  </section>
}
