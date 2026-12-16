import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchOpeningStock } from '../api/openingStock'
import StatusMessage from '../components/StatusMessage'
import { Icon, PageHeader, Spinner } from '../components/ui'
import { formatQuantityWithUnit } from '../utils/format'

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

export default function OpeningStockDetailPage() {
  const { id } = useParams()
  const [openingStock, setOpeningStock] = useState(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    setBusy(true)
    setError('')
    fetchOpeningStock(id)
      .then(setOpeningStock)
      .catch((err) => setError(apiErrorMessage(err)))
      .finally(() => setBusy(false))
  }, [id])

  if (busy) {
    return (
      <section className="page-section">
        <div className="loading-state"><Spinner label={`Loading opening stock record #${id}...`} /></div>
      </section>
    )
  }

  if (error || !openingStock) {
    return (
      <section className="page-section">
        <StatusMessage type="error">{error || 'Opening stock record not found.'}</StatusMessage>
        <Link className="btn btn-secondary" to="/inventory/opening-stock">
          <Icon name="arrow-left" size={16} /> Back to Opening Stock
        </Link>
      </section>
    )
  }

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Inventory Operations / Opening Stock"
        title={openingStock.opening_stock_number}
        subtitle={`Initial inventory balance snapshot created on ${openingStock.effective_date}`}
        actions={<Link className="btn btn-ghost" to="/inventory/opening-stock"><Icon name="arrow-left" size={16} /> Back to List</Link>}
      />

      <div className="stock-banner" role="note">
        <Icon name="info" size={16} />
        <span><strong>Immutable Historical Record:</strong> Posted opening stock entries cannot be edited or deleted. Corrections must be handled via a subsequent Stock Adjustment.</span>
      </div>

      <div className="detail-cards-grid">
        <div className="info-card">
          <h3>Product &amp; Storage</h3>
          <div className="detail-stack">
            <div>
              <span className="info-label">Product</span>
              <div className="info-value">{openingStock.product_name}</div>
              {openingStock.product_sku && (
                <div className="stock-meta">SKU: <code>{openingStock.product_sku}</code></div>
              )}
            </div>
            <div>
              <span className="info-label">Warehouse</span>
              <div className="info-value">
                {openingStock.warehouse_name} (<code>{openingStock.warehouse_code}</code>)
              </div>
            </div>
          </div>
        </div>

        <div className="info-card">
          <h3>Quantities &amp; Conversion</h3>
          <div className="detail-stack">
            <div>
              <span className="info-label">Entered Quantity</span>
              <div className="info-value stock-num">
                {formatQuantityWithUnit(openingStock.quantity, openingStock.unit)}
              </div>
            </div>
            {openingStock.unit === 'master box' && (
              <div>
                <span className="info-label">Conversion Factor</span>
                <div>{openingStock.conversion_factor} pieces per master box</div>
              </div>
            )}
            <div>
              <span className="info-label">Authoritative Base Quantity</span>
              <div className="info-value stock-emphasis stock-num">
                {Number(openingStock.base_quantity).toLocaleString('en-IN')} pcs
              </div>
            </div>
          </div>
        </div>

        <div className="info-card">
          <h3>Valuation &amp; Cost Basis</h3>
          <div className="detail-stack">
            <div>
              <span className="info-label">Cost per Piece</span>
              <div className="info-value stock-num">{money(openingStock.cost_per_piece)} / pc</div>
            </div>
            <div>
              <span className="info-label">Total Opening Valuation</span>
              <div className="info-value stock-emphasis stock-num qty-in">{money(openingStock.opening_value)}</div>
            </div>
            <div>
              <span className="info-label">Initial WAC Established</span>
              <div className="info-value stock-num">{money(openingStock.cost_per_piece)}</div>
            </div>
          </div>
        </div>

        <div className="info-card">
          <h3>Audit &amp; Context</h3>
          <div className="detail-stack">
            <div>
              <span className="info-label">Reason</span>
              <div>
                <span className="type-chip">{openingStock.reason}</span>
              </div>
            </div>
            <div>
              <span className="info-label">Notes</span>
              <div className={openingStock.note ? '' : 'stock-muted'}>
                {openingStock.note || 'None recorded'}
              </div>
            </div>
            <div>
              <span className="info-label">Created By</span>
              <div>
                {openingStock.created_by_username || 'System'}{' '}
                <span className="stock-meta stock-meta-inline">
                  on {new Date(openingStock.created_at).toLocaleString()}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
