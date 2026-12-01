import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { apiErrorMessage, apiForbiddenMessage } from '../api/client'
import { useToast } from '../components/Toast'
import { cancelInvoice, deleteDraftInvoice, fetchCorrectionEligibility, fetchInvoice, postInvoice, printInvoicePdf } from '../api/invoices'
import CreditNotePanel from '../components/CreditNotePanel'
import StatusMessage from '../components/StatusMessage'
import { useAuth } from '../context/AuthContext'
import { formatQuantity, formatQuantityWithUnit, invoiceLabel } from '../utils/format'
import { formatRoundOff } from '../utils/roundOff'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }
function percent(value) { return value == null ? '—' : `${Number(value).toFixed(1)}%` }

const STATE_BADGE = {
  DRAFT: 'type-chip',
  POSTED: 'tax-chip',
  CANCELLED: 'state-cancelled',
}

export default function InvoiceDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin' || user?.normalized_role === 'admin'
  const [invoice, setInvoice] = useState(null)
  const [error, setError] = useState('')
  const toast = useToast()
  // Blocking errors: prominent toast first, inline message kept as a fallback.
  function showError(message) { setError(message); toast.error(message) }
  const [downloading, setDownloading] = useState(null)
  const [showCancel, setShowCancel] = useState(false)
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreditNote, setShowCreditNote] = useState(false)
  const [creditNoteMessage, setCreditNoteMessage] = useState('')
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
    setError('')
    try {
      await printInvoicePdf(id, { copy, invoiceNumber: invoice?.invoice_number || '' })
    } catch (err) {
      setError(apiErrorMessage(err))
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
    } catch (err) {
      showError(apiErrorMessage(err, { action: 'posting invoice' }))
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (!reason.trim()) { setError('Enter a cancellation reason.'); return }
    setBusy(true)
    setError('')
    try {
      const updated = await cancelInvoice(id, reason.trim())
      setInvoice(updated)
      setShowCancel(false)
      setReason('')
    } catch (err) {
      if (err.response?.status === 403) {
        setError(apiForbiddenMessage(err, 'cancel invoices'))
      } else {
        setError(apiErrorMessage(err, { action: 'cancelling invoice' }))
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteDraft() {
    setDeleting(true)
    setError('')
    try {
      await deleteDraftInvoice(id)
      navigate('/invoices', {
        state: { successMessage: `Draft invoice ${invoiceLabel(invoice)} deleted successfully.` },
      })
    } catch (err) {
      setError(apiErrorMessage(err))
      setShowDeleteModal(false)
    } finally {
      setDeleting(false)
    }
  }

  if (error && !invoice) return <section className="page-section"><StatusMessage>{error}</StatusMessage><Link className="quiet-button" to="/invoices">Back to invoices</Link></section>
  if (!invoice) return <section className="page-section"><div className="empty-state">Loading invoice...</div></section>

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
    <header className="detail-toolbar">
      <Link className="quiet-button" to="/invoices">← Invoices</Link>
      <div className="detail-actions">
        {isPosted && <>
          <button className="quiet-button" onClick={() => handlePrint('original')} disabled={Boolean(downloading)}>
            {downloading === 'original' ? 'Preparing...' : 'Print Original'}
          </button>
          <button className="quiet-button" onClick={() => handlePrint('duplicate')} disabled={Boolean(downloading)}>
            {downloading === 'duplicate' ? 'Preparing...' : 'Print Duplicate'}
          </button>
          <button className="quiet-button" onClick={() => handlePrint('reprint')} disabled={Boolean(downloading)}>
            {downloading === 'reprint' ? 'Preparing...' : 'Reprint'}
          </button>
        </>}
        {/* DRAFT: Edit, Post, and Delete buttons */}
        {invoice.state === 'DRAFT' && <>
          <Link id="edit-draft-btn" className="quiet-button" to={`/invoices/new?edit=${id}`} style={{ fontWeight: 600 }}>View / Edit draft</Link>
          <button id="post-draft-btn" className="primary-button" onClick={handlePostDraft} disabled={busy || deleting}>
            {busy ? 'Posting...' : 'Post invoice'}
          </button>
          {canDeleteDraft && (
            <button
              id="delete-draft-btn"
              type="button"
              className="quiet-button"
              style={{ color: 'var(--red)', fontWeight: 600 }}
              onClick={() => { setError(''); setShowDeleteModal(true) }}
              disabled={busy || deleting}
            >
              Delete draft
            </button>
          )}
        </>}
        {/* POSTED: Post action available only for admin and before correction */}
        {isPosted && (
          <button type="button" className="quiet-button" onClick={() => { setCreditNoteMessage(''); setShowCreditNote(true) }} disabled={busy}>Issue credit note</button>
        )}
        {isAdmin && isPosted && !invoice.replacement_invoice && (
          <button className="quiet-button" style={{ color: 'var(--red)' }} onClick={() => setShowCancel(true)} disabled={busy}>Cancel invoice</button>
        )}
      </div>
    </header>
    <StatusMessage>{error}</StatusMessage>
    {creditNoteMessage && <p className="field-help" role="status" style={{ fontSize: 12, color: 'var(--green)' }}>{creditNoteMessage}</p>}

    {showCreditNote && isPosted && (
      <CreditNotePanel
        invoice={invoice}
        onClose={() => setShowCreditNote(false)}
        onCreated={async (note) => {
          setShowCreditNote(false)
          setCreditNoteMessage(`Credit note ${note.credit_note_number} created${note.destination_warehouse_name ? `; stock returned to ${note.destination_warehouse_name}` : '; stock returned to Main'}.`)
          try { setInvoice(await fetchInvoice(id)) } catch { /* keep the current view */ }
        }}
      />
    )}

    {showCancel && <div className="record-form">
      <div className="form-heading"><div><p className="eyebrow">Cancellation</p><h2>Cancel invoice {invoiceLabel(invoice)}</h2></div></div>
      <p className="field-help" style={{ marginBottom: 10 }}>Cancellation reverses the stock movement with a compensating SALE_REVERSAL ledger entry. The original sale remains in history and the invoice becomes immutable.</p>
      <label className="filter-field" style={{ display: 'block' }}>Reason<textarea style={{ display: 'block', width: '100%', marginTop: 6, border: '1px solid #cbd5cd', padding: '10px 11px', fontFamily: 'inherit', resize: 'vertical' }} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this invoice being cancelled?" /></label>
      <div className="form-actions">
        <button type="button" className="quiet-button" onClick={() => setShowCancel(false)}>Keep invoice</button>
        <button type="button" className="primary-button" style={{ background: 'var(--red)' }} onClick={cancel} disabled={busy}>{busy ? 'Cancelling...' : 'Cancel invoice'}</button>
      </div>
    </div>}

    {/* POSTED: Correct Invoice panel */}
    {isAdmin && isPosted && (
      <div className="record-form" style={{ marginBottom: 16 }}>
        <div className="form-heading"><div><p className="eyebrow">Correction</p><h2>Correct this invoice</h2></div></div>
        {eligibility === null && <p className="field-help">Checking eligibility…</p>}
        {eligibility?.eligible && (
          <>
            <p className="field-help" style={{ marginBottom: 10 }}>This invoice has no payments or credit notes — it is eligible for correction. A new replacement invoice will be created atomically.</p>
            <Link id="correct-invoice-btn" className="primary-button" to={`/invoices/new?amend=${id}`} style={{ display: 'inline-block', marginTop: 6 }}>Correct invoice →</Link>
          </>
        )}
        {eligibility && !eligibility.eligible && (
          <p id="correction-ineligible-msg" className="field-help" style={{ color: 'var(--red)', marginBottom: 0 }}>
            {eligibility.reason.startsWith('Correction unavailable') ? eligibility.reason : `Correction unavailable: ${eligibility.reason}`}
          </p>
        )}
      </div>
    )}

    {/* CANCELLED: show link to replacement or to original */}
    {isCancelled && invoice.replacement_invoice && (
      <div className="record-form" style={{ marginBottom: 16, border: '1px solid #d4edda', background: '#f8fff9' }}>
        <p className="field-help" style={{ marginBottom: 6 }}>This invoice was corrected. The replacement is:</p>
        <Link id="view-replacement-btn" className="quiet-button" to={`/invoices/${invoice.replacement_invoice}`}>
          View replacement → {invoice.replacement_invoice_number || invoice.replacement_invoice}
        </Link>
      </div>
    )}
    {invoice.amended_from_invoice && (
      <div className="record-form" style={{ marginBottom: 16, border: '1px solid #cce5ff', background: '#f0f8ff' }}>
        <p className="field-help" style={{ marginBottom: 6 }}>This invoice is a correction of:</p>
        <Link id="view-original-btn" className="quiet-button" to={`/invoices/${invoice.amended_from_invoice}`}>
          View original → {invoice.amended_from_invoice_number || invoice.amended_from_invoice}
        </Link>
      </div>
    )}

    <div className="print-sheet">
      <div className="invoice-detail-head">
        <div>
          <p className="eyebrow">Invoice</p>
          <h1>{invoiceLabel(invoice)}</h1>
          <p>{invoice.invoice_date}{invoice.created_at ? ` · ${String(invoice.created_at).slice(11, 16)}` : ''}</p>
        </div>
        <div className="detail-status">
          <span className={STATE_BADGE[invoice.state] || 'type-chip'}>{invoice.state}</span>
          <strong>{invoice.payment_type} sale ({invoice.tax_mode})</strong><br />
          <span>Payment: {invoice.payment_status}</span><br />
          <span>Supply: {invoice.place_of_supply || '—'}</span><br />
          <span>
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
          {isCancelled && <span style={{ color: 'var(--red)' }}>Cancelled: {invoice.cancellation_reason}{invoice.cancelled_at ? ` (${String(invoice.cancelled_at).slice(0, 10)})` : ''}</span>}
        </div>
      </div>
      <table className="detail-table">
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
      </table>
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
      {isCancelled && <p className="field-help" style={{ marginTop: 14 }}>This invoice was cancelled. Stock was restored through a sale-reversal movement; the original sale remains in the ledger.</p>}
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

    {showDeleteModal && (
      <div
        className="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-draft-detail-title"
        style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(0,0,0,0.5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
        }}
      >
        <div
          className="modal-content"
          style={{
            backgroundColor: 'white',
            borderRadius: '8px',
            padding: '1.5rem',
            maxWidth: '450px',
            width: '90%',
            boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)',
          }}
        >
          <h3 id="delete-draft-detail-title" style={{ marginTop: 0, color: '#111827' }}>Delete Draft Invoice?</h3>
          <p style={{ color: '#4b5563', lineHeight: 1.5 }}>
            This will permanently remove this draft invoice and its line items. This action cannot be undone.
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '1.5rem' }}>
            <button
              type="button"
              className="quiet-button"
              onClick={() => setShowDeleteModal(false)}
              disabled={deleting}
            >
              Cancel
            </button>
            <button
              id="confirm-delete-draft-btn"
              type="button"
              className="primary-button"
              style={{ background: 'var(--red)' }}
              onClick={handleDeleteDraft}
              disabled={deleting}
            >
              {deleting ? 'Deleting...' : 'Delete Draft'}
            </button>
          </div>
        </div>
      </div>
    )}
  </section>
}
