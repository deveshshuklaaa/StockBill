import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import api, { apiErrorMessage, apiForbiddenMessage } from '../api/client'
import { deletePurchase, fetchPurchase } from '../api/purchases'
import StatusMessage from '../components/StatusMessage'
import { useToast } from '../components/Toast'
import { Field, Icon, Spinner, StatusBadge } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useConfirm } from '../hooks/useConfirm'
import { formatQuantity, formatDate } from '../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// 2026-09-12 -> 12-09-2026
export default function PurchaseDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const [purchase, setPurchase] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCancel, setShowCancel] = useState(false)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState('')
  const toast = useToast()
  const confirm = useConfirm()

  function load() {
    fetchPurchase(id)
      .then(setPurchase)
      .catch((err) => setError(apiErrorMessage(err)))
  }

  useEffect(load, [id])

  async function post() {
    setBusy(true); setError('')
    try {
      const { data } = await api.post(`/purchase-invoices/${id}/post/`)
      setPurchase(data)
      toast.success('Purchase posted and stock received.')
    } catch (err) {
      const message = apiForbiddenMessage(err, 'post purchases', 'posting purchase')
      setError(message)
      toast.error(message)
    } finally { setBusy(false) }
  }

  async function cancel() {
    if (!reason.trim()) { setReasonError('Enter a cancellation reason.'); return }
    setReasonError('')
    setBusy(true); setError('')
    try {
      const { data } = await api.post(`/purchase-invoices/${id}/cancel/`, { reason: reason.trim() })
      setPurchase(data)
      setShowCancel(false)
      toast.success('Purchase cancelled and stock reversed.')
    } catch (err) {
      const message = apiForbiddenMessage(err, 'cancel purchases', 'cancelling purchase')
      setError(message)
      toast.error(message)
    } finally { setBusy(false) }
  }

  async function handleDeleteDraft() {
    const ok = await confirm({
      title: 'Delete draft purchase?',
      body: `This will permanently remove draft purchase ${purchase.purchase_number || `#${purchase.id}`}. This action cannot be undone.`,
      tone: 'danger',
      confirmLabel: 'Yes, delete',
    })
    if (!ok) return
    setBusy(true); setError('')
    try {
      await deletePurchase(id)
      toast.success('Draft purchase deleted.')
      navigate('/purchases')
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally { setBusy(false) }
  }

  if (error && !purchase) return <section className="page-section"><StatusMessage>{error}</StatusMessage><Link className="btn btn-ghost" to="/purchases"><Icon name="arrow-left" /> Back to purchases</Link></section>
  if (!purchase) return <section className="page-section"><div className="empty-state"><Spinner label="Loading purchase..." /></div></section>

  const isDraft = purchase.state === 'DRAFT'
  const isPosted = purchase.state === 'POSTED'

  return <section className="page-section invoice-detail-page">
    <div className="detail-toolbar">
      <Link className="btn btn-ghost" to="/purchases"><Icon name="arrow-left" /> Purchases</Link>
      {isAdmin && purchase.state !== 'CANCELLED' && <div className="detail-actions">
        {isDraft && <>
          <Link className="btn btn-secondary" to={`/purchases/new?edit=${purchase.id}`}><Icon name="edit" /> Edit Draft</Link>
          <button type="button" className="btn btn-danger" onClick={handleDeleteDraft} disabled={busy}><Icon name="trash" /> Delete Draft</button>
          <button type="button" className="btn btn-primary" onClick={post} disabled={busy} aria-busy={busy || undefined}><Icon name="check" /> {busy ? 'Receiving...' : 'Post & receive stock'}</button>
        </>}
        {isPosted && <button type="button" className="btn btn-danger" onClick={() => setShowCancel(true)} disabled={busy}><Icon name="x" /> Cancel purchase</button>}
      </div>}
    </div>
    <StatusMessage>{error}</StatusMessage>

    {showCancel && <div className="record-form">
      <div className="form-heading"><div><p className="eyebrow">Cancellation</p><h2>Cancel purchase {purchase.purchase_number}</h2></div></div>
      <p className="field-help mb-4">Cancellation reverses stock with compensating ledger movements. It is blocked if the goods have already been sold.</p>
      <Field label="Reason" required error={reasonError} className="reason-field">
        <textarea rows={2} value={reason} onChange={(e) => { setReason(e.target.value); if (reasonError) setReasonError('') }} placeholder="Why is this purchase being cancelled?" />
      </Field>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => { setShowCancel(false); setReasonError('') }}>Keep purchase</button>
        <button type="button" className="btn btn-danger" onClick={cancel} disabled={busy} aria-busy={busy || undefined}>Cancel purchase</button>
      </div>
    </div>}

    <div className="print-sheet">
      <div className="invoice-detail-head">
        <div>
          <p className="eyebrow">Purchase</p>
          <h1>{purchase.purchase_number || `Draft #${purchase.id}`}</h1>
          <p>{formatDate(purchase.invoice_date)}{purchase.posted_at ? ` · posted ${String(purchase.posted_at).slice(0, 10)}` : ''}</p>
        </div>
        <div className="detail-status">
          <StatusBadge status={purchase.state} />
          <strong>{purchase.tax_mode} tax</strong>
          <span className="detail-status-line">Supplier: {purchase.supplier_name}</span>
        </div>
      </div>
      <div className="detail-parties">
        <div>
          <span>Supplier</span>
          {/* Show the snapshot the document was created with; the link goes
              to the live master record for two-way navigation. */}
          <strong><Link className="btn btn-link btn-sm" to={`/suppliers/${purchase.supplier}`}>{purchase.supplier_name_snapshot || purchase.supplier_name}</Link></strong>
          <span>{purchase.supplier_gstin_snapshot || 'Unregistered'}</span>
          <span>{purchase.supplier_state_snapshot}{purchase.supplier_state_code_snapshot ? ` (${purchase.supplier_state_code_snapshot})` : ''}</span>
        </div>
        <div>
          <span>Supplier bill</span>
          <strong>{purchase.supplier_invoice_no || '—'}</strong>
          <span>Warehouse: {purchase.warehouse_name}</span>
          {purchase.cancellation_reason && <span className="text-danger">Cancelled: {purchase.cancellation_reason}</span>}
        </div>
      </div>
      <div className="detail-table-scroll"><table className="detail-table">
        <thead><tr><th>Item</th><th>Qty</th><th>Base qty</th><th>Rate</th><th>Disc</th><th>Taxable</th><th>GST</th><th>Total</th><th>Cost/pc</th></tr></thead>
        <tbody>{(purchase.line_items || []).map((line) => <tr key={line.id}>
          <td><strong>{line.product_name_snapshot}</strong><small>HSN: {line.hsn_sac_snapshot || '-'}{line.sku_snapshot ? ` · ${line.sku_snapshot}` : ''}</small></td>
          <td>{formatQuantity(line.quantity, line.purchase_unit_name === 'master box' ? 'piece' : line.base_unit_snapshot)} {line.purchase_unit_name === 'master box' ? `M.Box (×${Number(line.conversion_factor)})` : line.base_unit_snapshot}</td>
          <td>{formatQuantity(line.base_quantity, line.base_unit_snapshot)}</td>
          <td>{money(line.rate)}</td>
          <td>{money(line.discount_amount)}</td>
          <td>{money(line.taxable_value)}</td>
          <td>{Number(line.tax_rate).toFixed(0)}%<br /><small>{Number(line.igst_amount) > 0 ? `I:${money(line.igst_amount)}` : `C:${money(line.cgst_amount)} S:${money(line.sgst_amount)}`}</small></td>
          <td>{money(line.line_total)}</td>
          <td><strong>{money(line.unit_cost_snapshot)}</strong></td>
        </tr>)}</tbody>
      </table></div>
      <div className="detail-total">
        <span>Taxable {money(purchase.taxable_total)} · GST {money(Number(purchase.cgst_total) + Number(purchase.sgst_total) + Number(purchase.igst_total))}</span>
        <strong>{money(purchase.total_amount)}</strong>
      </div>
    </div>
  </section>
}
