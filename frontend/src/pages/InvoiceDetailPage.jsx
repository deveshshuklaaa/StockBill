import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { apiErrorMessage, apiForbiddenMessage } from '../api/client'
import { useToast } from '../components/Toast'
import { cancelInvoice, deleteDraftInvoice, fetchCorrectionEligibility, fetchInvoice, postInvoice, printInvoicePdf } from '../api/invoices'
import CreditNotePanel from '../components/CreditNotePanel'
import StatusMessage from '../components/StatusMessage'
import { Field, Icon, Spinner, StatusBadge } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useConfirm } from '../hooks/useConfirm'
import { formatQuantity, formatQuantityWithUnit, invoiceLabel, formatDate } from '../utils/format'
import { formatRoundOff } from '../utils/roundOff'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }
function percent(value) { return value == null ? '—' : `${Number(value).toFixed(1)}%` }

// 2026-09-12 -> 12-09-2026
export default function InvoiceDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin' || user?.normalized_role === 'admin'
  const [invoice, setInvoice] = useState(null)
  const [error, setError] = useState('')
  const toast = useToast()
  const confirm = useConfirm()
  const [downloading, setDownloading] = useState(null)
  const [showCancel, setShowCancel] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState('')
  const [cancelError, setCancelError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreditNote, setShowCreditNote] = useState(false)
  // Correction eligibility (for POSTED invoices)
  const [eligibility, setEligibility] = useState(null) // null=loading, { eligible, reason }

  useEffect(() => {
    let cancelled = false
    setEligibility(null)
    fetchInvoice(id)
      .then((data) => {
        if (!cancelled) {
          setInvoice(data)
          // Prefetch correction eligibility for POSTED invoices
          if (data.state === 'POSTED') {
            fetchCorrectionEligibility(data.id)
              .then((elig) => { if (!cancelled) setEligibility(elig) })
              .catch(() => { if (!cancelled) setEligibility({ eligible: false, reason: 'Could not determine eligibility.' }) })
          }
        }
      })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
    return () => { cancelled = true }
  }, [id])

  async function handlePrint(copy = 'original') {
    setDownloading(copy)
    try {
      await printInvoicePdf(id, { copy, invoiceNumber: invoice?.invoice_number || '' })
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally {
      setDownloading(null)
    }
  }

  async function handlePostDraft() {
    setBusy(true)
    setError('')
    try {
      const updated = await postInvoice(id)
      setInvoice(updated)
      toast.success('Invoice posted.')
    } catch (err) {
      // Blocking error (e.g. insufficient stock): toast plus a persistent inline copy.
      const message = apiErrorMessage(err, { action: 'posting invoice' })
      setError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (!reason.trim()) { setReasonError('Enter a cancellation reason.'); return }
    setReasonError('')
    setCancelError('')
    setBusy(true)
    try {
      const updated = await cancelInvoice(id, reason.trim())
      setInvoice(updated)
      setShowCancel(false)
      setReason('')
      toast.success(`Invoice ${invoiceLabel(updated)} cancelled.`)
    } catch (err) {
      const message = err.response?.status === 403
        ? apiForbiddenMessage(err, 'cancel invoices')
        : apiErrorMessage(err, { action: 'cancelling invoice' })
      setCancelError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteDraft() {
    const ok = await confirm({
      title: 'Delete draft invoice?',
      body: 'This will permanently remove this draft invoice and its line items. This action cannot be undone.',
      tone: 'danger',
      confirmLabel: 'Yes, delete',
    })
    if (!ok) return
    setDeleting(true)
    try {
      await deleteDraftInvoice(id)
      navigate('/invoices', {
        state: { successMessage: `Draft invoice ${invoiceLabel(invoice)} deleted successfully.` },
      })
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally {
      setDeleting(false)
    }
  }

  if (error && !invoice) return <section className="page-section"><StatusMessage>{error}</StatusMessage><Link className="btn btn-ghost" to="/invoices"><Icon name="arrow-left" /> Back to invoices</Link></section>
  if (!invoice) return <section className="page-section"><div className="empty-state"><Spinner label="Loading invoice..." /></div></section>

  const isCancelled = invoice.state === 'CANCELLED'
  const isPosted = invoice.state === 'POSTED'
  const profit = invoice.state === 'DRAFT' ? null : invoice.profit_summary
  const canDeleteDraft = invoice.state === 'DRAFT' && (isAdmin || !invoice.created_by || invoice.created_by === user?.id)
  const totalDiscount = (invoice.line_items || []).reduce((sum, line) => sum + Number(line.discount_amount || 0), 0)
  const totalTaxable = (invoice.line_items || []).reduce((sum, line) => sum + Number(line.taxable_value_snapshot || 0), 0)
  const totalCgst = (invoice.line_items || []).reduce((sum, line) => sum + Number(line.cgst_amount || 0), 0)
  const totalSgst = (invoice.line_items || []).reduce((sum, line) => sum + Number(line.sgst_amount || 0), 0)
  const totalIgst = (invoice.line_items || []).reduce((sum, line) => sum + Number(line.igst_amount || 0), 0)

  return <section className="page-section invoice-detail-page">
    <div className="detail-toolbar">
      <Link className="btn btn-ghost" to="/invoices"><Icon name="arrow-left" /> Invoices</Link>
      <div className="detail-actions">
        {isPosted && <>
          <button type="button" className="btn btn-ghost" onClick={() => handlePrint('original')} disabled={Boolean(downloading)}>
            <Icon name="print" /> {downloading === 'original' ? 'Preparing...' : 'Print Original'}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => handlePrint('duplicate')} disabled={Boolean(downloading)}>
            <Icon name="print" /> {downloading === 'duplicate' ? 'Preparing...' : 'Print Duplicate'}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => handlePrint('reprint')} disabled={Boolean(downloading)}>
            <Icon name="print" /> {downloading === 'reprint' ? 'Preparing...' : 'Reprint'}
          </button>
        </>}
        {/* DRAFT: Edit, Post, and Delete buttons */}
        {invoice.state === 'DRAFT' && <>
          <Link id="edit-draft-btn" className="btn btn-secondary" to={`/invoices/new?edit=${id}`}><Icon name="edit" /> View / Edit draft</Link>
          <button id="post-draft-btn" type="button" className="btn btn-primary" onClick={handlePostDraft} disabled={busy || deleting} aria-busy={busy || undefined}>
            <Icon name="check" /> {busy ? 'Posting...' : 'Post invoice'}
          </button>
          {canDeleteDraft && (
            <button
              id="delete-draft-btn"
              type="button"
              className="btn btn-danger"
              onClick={handleDeleteDraft}
              disabled={busy || deleting}
            >
              <Icon name="trash" /> Delete draft
            </button>
          )}
        </>}
        {/* POSTED: credit note, cancel */}
        {isPosted && (
          <button type="button" className="btn btn-secondary" onClick={() => setShowCreditNote(true)} disabled={busy}><Icon name="receipt" /> Issue credit note</button>
        )}
        {isAdmin && isPosted && !invoice.replacement_invoice && (
          <button type="button" className="btn btn-danger" onClick={() => setShowCancel(true)} disabled={busy}><Icon name="x" /> Cancel invoice</button>
        )}
      </div>
    </div>
    <StatusMessage>{error}</StatusMessage>

    {showCreditNote && isPosted && (
      <CreditNotePanel
        invoice={invoice}
        onClose={() => setShowCreditNote(false)}
        onCreated={async (note) => {
          setShowCreditNote(false)
          toast.success(`Credit note ${note.credit_note_number} created${note.destination_warehouse_name ? `; stock returned to ${note.destination_warehouse_name}` : '; stock returned to Main'}.`)
          try { setInvoice(await fetchInvoice(id)) } catch { /* keep the current view */ }
        }}
      />
    )}

    {showCancel && <div className="record-form">
      <div className="form-heading"><div><p className="eyebrow">Cancellation</p><h2>Cancel invoice {invoiceLabel(invoice)}</h2></div></div>
      <p className="field-help mb-4">Cancellation reverses the stock movement with a compensating SALE_REVERSAL ledger entry. The original sale remains in history and the invoice becomes immutable.</p>
      <StatusMessage>{cancelError}</StatusMessage>
      <Field label="Reason" required error={reasonError} className="reason-field">
        <textarea rows={2} value={reason} onChange={(e) => { setReason(e.target.value); if (reasonError) setReasonError('') }} placeholder="Why is this invoice being cancelled?" />
      </Field>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => { setShowCancel(false); setReasonError(''); setCancelError('') }}>Keep invoice</button>
        <button type="button" className="btn btn-danger" onClick={cancel} disabled={busy} aria-busy={busy || undefined}>{busy ? 'Cancelling...' : 'Cancel invoice'}</button>
      </div>
    </div>}

    {/* POSTED: Correct Invoice panel */}
    {isAdmin && isPosted && (
      <div className="record-form">
        <div className="form-heading"><div><p className="eyebrow">Correction</p><h2>Correct this invoice</h2></div></div>
        {eligibility === null && <p className="field-help">Checking eligibility…</p>}
        {eligibility?.eligible && (
          <>
            <p className="field-help mb-4">This invoice has no payments or credit notes — it is eligible for correction. A new replacement invoice will be created atomically.</p>
            <Link id="correct-invoice-btn" className="btn btn-primary" to={`/invoices/new?amend=${id}`}><Icon name="edit" /> Correct invoice →</Link>
          </>
        )}
        {eligibility && !eligibility.eligible && (
          <p id="correction-ineligible-msg" className="field-help text-danger">
            {eligibility.reason.startsWith('Correction unavailable') ? eligibility.reason : `Correction unavailable: ${eligibility.reason}`}
          </p>
        )}
      </div>
    )}

    {/* CANCELLED: show link to replacement or to original */}
    {isCancelled && invoice.replacement_invoice && (
      <div className="detail-notice detail-notice-success">
        <p className="field-help">This invoice was corrected. The replacement is:</p>
        <Link id="view-replacement-btn" className="btn btn-ghost" to={`/invoices/${invoice.replacement_invoice}`}>
          View replacement → {invoice.replacement_invoice_number || invoice.replacement_invoice}
        </Link>
      </div>
    )}
    {invoice.amended_from_invoice && (
      <div className="detail-notice detail-notice-info">
        <p className="field-help">This invoice is a correction of:</p>
        <Link id="view-original-btn" className="btn btn-ghost" to={`/invoices/${invoice.amended_from_invoice}`}>
          View original → {invoice.amended_from_invoice_number || invoice.amended_from_invoice}
        </Link>
      </div>
    )}

    <div className="print-sheet">
      <div className="invoice-detail-head">
        <div>
          <p className="eyebrow">Invoice</p>
          <h1>{invoiceLabel(invoice)}</h1>
          <p>{formatDate(invoice.invoice_date)}{invoice.created_at ? ` · ${String(invoice.created_at).slice(11, 16)}` : ''}</p>
        </div>
        <div className="detail-status">
          <StatusBadge status={invoice.state} />
          <strong>{invoice.payment_type} sale ({invoice.tax_mode})</strong>
          <span className="detail-status-line">Payment: <StatusBadge status={invoice.payment_status} /></span>
          <span className="detail-status-line">Supply: {invoice.place_of_supply || '—'}</span>
          <span className="detail-status-line">
            Stock from: {invoice.source_warehouse
              ? `${invoice.source_warehouse_name || 'Warehouse'}${invoice.source_warehouse_code ? ` (${invoice.source_warehouse_code})` : ''}`
              : 'Main (default)'}
          </span>
        </div>
      </div>
      <div className="detail-parties">
        <div>
          <span>Bill to</span>
          <strong>{invoice.customer_name || 'Walk-in customer'}</strong>
          <span>{invoice.customer_gstin_snapshot || 'Unregistered'}</span>
          <span>{invoice.billing_address_snapshot || ''}</span>
          <span>{invoice.state_snapshot}{invoice.pincode_snapshot ? ` · ${invoice.pincode_snapshot}` : ''}</span>
        </div>
        <div>
          <span>Seller</span>
          <strong>{invoice.seller_business_name_snapshot || ''}</strong>
          <span>{invoice.seller_gstin_snapshot || ''}</span>
          <span>{invoice.seller_address_snapshot || ''}</span>
        </div>
        <div>
          <span>Notes</span>
          <strong>{invoice.notes || '—'}</strong>
          {isCancelled && <span className="text-danger">Cancelled: {invoice.cancellation_reason}{invoice.cancelled_at ? ` (${String(invoice.cancelled_at).slice(0, 10)})` : ''}</span>}
        </div>
      </div>
      <div className="detail-table-scroll"><table className="detail-table">
        <thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Discount</th><th>Taxable</th><th>GST</th><th>Total</th></tr></thead>
        <tbody>{(invoice.line_items || []).map((line) => <tr key={line.id}>
          <td>{line.product_name}<br /><small>HSN: {line.hsn_sac_snapshot || '-'}</small></td>
          <td>
          {formatQuantity(line.quantity, line.sales_unit_name === 'master box' ? 'piece' : (line.base_unit_snapshot || 'piece'))} {line.sales_unit_name === 'master box' ? `M.Box (×${Number(line.conversion_factor)})` : (line.base_unit_snapshot || 'pcs')}
          {line.base_quantity != null && Number(line.conversion_factor || 1) > 1 && (
            <> <br /><small>= {formatQuantityWithUnit(line.base_quantity, line.base_unit_snapshot || 'piece')}</small> </>
          )}
        </td>
          <td>{money(line.rate_charged)}</td>
          <td>{money(line.discount_amount)}</td>
          <td>{money(line.taxable_value_snapshot)}</td>
          <td>{Number(line.tax_rate)}%<br /><small>{Number(line.igst_amount) > 0 ? `I:${money(line.igst_amount)}` : `C:${money(line.cgst_amount)} S:${money(line.sgst_amount)}`}</small></td>
          <td>{money(line.line_total)}</td>
        </tr>)}</tbody>
      </table></div>
      <div className="detail-total">
        <span>
          Taxable {money(totalTaxable)}
          {totalDiscount > 0 ? ` · Discount ${money(totalDiscount)}` : ''}
          {totalCgst > 0 ? ` · CGST ${money(totalCgst)}` : ''}
          {totalSgst > 0 ? ` · SGST ${money(totalSgst)}` : ''}
          {totalIgst > 0 ? ` · IGST ${money(totalIgst)}` : ''}
          {Number(invoice.round_off || 0) !== 0 ? ` · Round off ${formatRoundOff(invoice.round_off)}` : ''}
        </span>
        <strong>{money(invoice.total_amount)}</strong>
      </div>
      {isCancelled && <p className="field-help mt-4">This invoice was cancelled. Stock was restored through a sale-reversal movement; the original sale remains in the ledger.</p>}
    </div>

    {profit && <section className="record-form invoice-profit-panel" aria-labelledby="invoice-margin-title">
      <div className="form-heading"><div><p className="eyebrow">Profitability</p><h2 id="invoice-margin-title">Invoice margin</h2></div></div>
      <p className="field-help">Original invoice amounts, excluding GST. Margin = gross profit ÷ cost × 100. Credit notes are not deducted here.</p>
      {isCancelled && <p className="field-help">Cancelled invoice: original figures for reference only; excluded from active reports.</p>}
      <div className="metric-grid">
        <div className="metric-card"><div className="metric-label">Taxable sales</div><div className="metric-value">{money(profit.taxable_sales_revenue)}</div></div>
        <div className="metric-card"><div className="metric-label">Cost of goods sold</div><div className="metric-value">{money(profit.taxable_cogs)}</div></div>
        <div className="metric-card"><div className="metric-label">Gross profit</div><div className="metric-value">{money(profit.gross_profit)}</div></div>
        <div className="metric-card"><div className="metric-label">Margin</div><div className="metric-value">{percent(profit.margin_percent)}</div></div>
      </div>
      <div className="table-scroll">
        <table aria-label="Product margins in this invoice">
          <thead><tr><th>Product</th><th>Qty (base units)</th><th>Taxable sales</th><th>Cost</th><th>Gross profit</th><th>Margin</th></tr></thead>
          <tbody>{profit.products.map((product) => <tr key={`${product.product_id}-${product.product_name}-${product.base_unit}`}>
            <td>{product.product_name}</td>
            <td>{formatQuantityWithUnit(product.base_quantity, product.base_unit || 'piece')}</td>
            <td>{money(product.taxable_sales_revenue)}</td>
            <td>{money(product.taxable_cogs)}</td>
            <td>{money(product.gross_profit)}</td>
            <td>{percent(product.margin_percent)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>}
    {invoice.state === 'DRAFT' && <p className="field-help">Margin is available after posting, when historical costs are finalized.</p>}

  </section>
}
