import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { fetchAdjustment } from '../api/adjustments'
import { apiErrorMessage } from '../api/client'
import StatusMessage from '../components/StatusMessage'
import { Icon, PageHeader, Spinner } from '../components/ui'
import { formatQuantityWithUnit } from '../utils/format'

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const TYPE_BADGE = {
  STOCK_ADJUSTMENT_IN: 'status-badge status-badge-success',
  STOCK_ADJUSTMENT_OUT: 'status-badge status-badge-danger',
}

export default function StockAdjustmentDetailPage() {
  const { id } = useParams()
  const [adjustment, setAdjustment] = useState(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    setBusy(true)
    setError('')
    fetchAdjustment(id)
      .then(setAdjustment)
      .catch((err) => setError(apiErrorMessage(err)))
      .finally(() => setBusy(false))
  }, [id])

  if (busy) {
    return (
      <section className="page-section">
        <div className="loading-state"><Spinner label="Loading adjustment details..." /></div>
      </section>
    )
  }

  if (error || !adjustment) {
    return (
      <section className="page-section">
        <StatusMessage>{error || 'Adjustment not found.'}</StatusMessage>
        <Link className="btn btn-secondary" to="/inventory/adjustments">
          <Icon name="arrow-left" size={16} /> Back to Adjustments
        </Link>
      </section>
    )
  }

  const isIn = adjustment.adjustment_type === 'STOCK_ADJUSTMENT_IN'

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Inventory Operations / Adjustments"
        title={adjustment.adjustment_number}
        subtitle={`Effective date: ${adjustment.effective_date} · Recorded ${new Date(adjustment.created_at).toLocaleString('en-IN')}`}
        actions={<>
          <span className={TYPE_BADGE[adjustment.adjustment_type] || 'type-chip'}>
            {isIn ? '+ IN (Stock Increase)' : '- OUT (Stock Decrease)'}
          </span>
          <Link className="btn btn-ghost" to="/inventory/adjustments">
            <Icon name="arrow-left" size={16} /> Back to List
          </Link>
        </>}
      />

      <div className="stock-banner" role="note">
        <Icon name="info" size={16} />
        <span><strong>Append-Only Record:</strong> This stock adjustment is an immutable historical event.
        It cannot be modified or deleted. Any corrective movement must be recorded as a compensating adjustment.</span>
      </div>

      <div className="table-frame stock-detail-card">
        <h2 className="inv-section-title">Adjustment Details</h2>
        <div className="stock-detail-grid">
          <div>
            <span className="stock-meta">Product</span>
            <strong>{adjustment.product_name}</strong>
            {adjustment.product_sku && (
              <span className="stock-meta">SKU: {adjustment.product_sku}</span>
            )}
          </div>

          <div>
            <span className="stock-meta">Warehouse</span>
            <strong>{adjustment.warehouse_name}</strong>
            {adjustment.warehouse_code && (
              <span className="stock-meta">Code: {adjustment.warehouse_code}</span>
            )}
          </div>

          <div>
            <span className="stock-meta">Entered Quantity</span>
            <strong className="stock-num">{formatQuantityWithUnit(adjustment.quantity, adjustment.unit)}</strong>
            {adjustment.unit === 'master box' && (
              <span className="stock-meta">Conversion: {adjustment.conversion_factor} pcs/box</span>
            )}
          </div>

          <div>
            <span className="stock-meta">Authoritative Base Pieces</span>
            <strong className={`stock-emphasis stock-num ${isIn ? 'qty-in' : 'qty-out'}`}>
              {isIn ? `+${formatQuantityWithUnit(adjustment.base_quantity, 'piece')}` : `-${formatQuantityWithUnit(adjustment.base_quantity, 'piece')}`}
            </strong>
          </div>

          <div>
            <span className="stock-meta">Unit Cost Snapshot</span>
            <strong className="stock-num">{money(adjustment.cost_per_base_unit_snapshot)} / piece</strong>
          </div>

          <div>
            <span className="stock-meta">Adjustment Total Value</span>
            <strong className="stock-emphasis stock-num">{money(adjustment.adjustment_value)}</strong>
          </div>

          <div>
            <span className="stock-meta">Reason</span>
            <strong>{adjustment.reason}</strong>
          </div>

          <div>
            <span className="stock-meta">Note / Reference</span>
            <span>{adjustment.note || 'None'}</span>
          </div>

          <div>
            <span className="stock-meta">Created By</span>
            <span>{adjustment.created_by_username || 'System'}</span>
          </div>

          <div>
            <span className="stock-meta">Created Timestamp</span>
            <span>{new Date(adjustment.created_at).toLocaleString('en-IN')}</span>
          </div>
        </div>
      </div>
    </section>
  )
}
