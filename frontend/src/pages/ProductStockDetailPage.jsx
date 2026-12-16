import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchProductInventory, fetchStockLedger } from '../api/inventory'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Icon, PageHeader, Pagination, Spinner } from '../components/ui'
import { formatMasterBoxView, formatNetWeight, formatQuantity, formatQuantityWithUnit, masterBoxSize } from '../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

function formatAttributes(attributes) {
  if (!attributes || Object.keys(attributes).length === 0) return null
  const parts = []
  const weight = formatNetWeight(attributes.net_weight)
  if (weight) parts.push(weight)
  if (attributes.units_per_master_box) parts.push(`${attributes.units_per_master_box} per M.Box`)
  return parts.join(' · ')
}

const MOVEMENT_LABELS = {
  OPENING_STOCK: 'Opening Stock',
  PURCHASE: 'Purchase',
  PURCHASE_REVERSAL: 'Purchase Reversal',
  SALE: 'Sale',
  SALE_REVERSAL: 'Sale Reversal',
  SALES_RETURN: 'Sales Return',
  PURCHASE_RETURN: 'Purchase Return',
  DAMAGE: 'Damage',
  ADJUSTMENT: 'Adjustment',
  TRANSFER_IN: 'Transfer In',
  TRANSFER_OUT: 'Transfer Out',
}

export default function ProductStockDetailPage() {
  const { productId } = useParams()
  const [productBalances, setProductBalances] = useState([])
  const [movements, setMovements] = useState([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(true)
  const [movementsBusy, setMovementsBusy] = useState(true)
  const [error, setError] = useState('')
  const latestLoad = useRef(0)

  useEffect(() => {
    // Route changed: drop the previous product's data immediately so a stale
    // render can never show the old product as the current one.
    const requestId = ++latestLoad.current
    setProductBalances([])
    setMovements([])
    setPage(1)
    setBusy(true)
    setError('')
    fetchProductInventory(productId)
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setProductBalances(data)
      })
      .catch((err) => {
        if (requestId !== latestLoad.current) return
        setError(apiErrorMessage(err))
      })
      .finally(() => {
        if (requestId === latestLoad.current) setBusy(false)
      })
    fetchStockLedger({ page: 1, product: productId })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setMovements(Array.isArray(data) ? data : data.results || [])
        setTotal(Number(data.count ?? 0))
      })
      .catch(() => {
        if (requestId !== latestLoad.current) return
      })
      .finally(() => {
        if (requestId === latestLoad.current) setMovementsBusy(false)
      })
  }, [productId])

  useEffect(() => {
    if (page === 1) return
    const requestId = ++latestLoad.current
    setMovementsBusy(true)
    fetchStockLedger({ page, product: productId })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setMovements(Array.isArray(data) ? data : data.results || [])
        setTotal(Number(data.count ?? 0))
      })
      .catch((err) => {
        if (requestId !== latestLoad.current) return
        if (err?.response?.status === 404 && page > 1) { setPage(1); return }
      })
      .finally(() => { if (requestId === latestLoad.current) setMovementsBusy(false) })
  }, [page, productId])

  if (busy || productBalances.length === 0) {
    return <section className="page-section">
      <StatusMessage>{productBalances.length === 0 && !busy ? (error || 'Product not found in inventory.') : ''}</StatusMessage>
      {productBalances.length === 0 && !busy
        ? <Link to="/inventory" className="btn btn-secondary"><Icon name="arrow-left" size={16} /> Back to inventory</Link>
        : <div className="loading-state"><Spinner label="Loading product details..." /></div>}
    </section>
  }

  // Defensive: only render balances that belong to the requested product.
  // The backend filter guarantees this, but the header must never be taken
  // from an unrelated row (e.g. first of an unfiltered page).
  const requestedId = Number(productId)
  const productRows = productBalances.filter(
    (balance) => Number(balance.product) === requestedId
  )

  // Rows not matching the route (stale response from a previous product)
  // must never render as the current product.
  if (productRows.length === 0) {
    return <section className="page-section"><div className="loading-state"><Spinner label="Loading product details..." /></div></section>
  }

  const firstBalance = productRows[0]
  const totalStock = productRows.reduce((sum, b) => sum + Number(b.quantity_on_hand), 0)
  const totalValue = productRows.reduce((sum, b) => sum + Number(b.quantity_on_hand) * Number(b.average_cost), 0)
  const attrs = formatAttributes(firstBalance.product_attributes)
  const productBoxSize = masterBoxSize({ attributes: firstBalance.product_attributes })
  const totalStockMasterBoxView = productBoxSize
    ? formatMasterBoxView(totalStock, productBoxSize)
    : ''

  return <section className="page-section">
    <PageHeader
      eyebrow={<><Link className="stock-crumb" to="/inventory">Inventory</Link> / Product detail</>}
      title={firstBalance.product_name}
      subtitle={attrs}
      actions={<Link className="btn btn-ghost" to="/inventory"><Icon name="arrow-left" size={16} /> Back to inventory</Link>}
    />
    <StatusMessage>{error}</StatusMessage>

    <div className="stock-summary">
      <div className="info-card">
        <div className="info-label">SKU</div>
        <div className="info-value">{firstBalance.product_sku || '-'}</div>
      </div>
      <div className="info-card">
        <div className="info-label">Category</div>
        <div className="info-value">{firstBalance.product_category_name || '-'}</div>
      </div>
      <div className="info-card">
        <div className="info-label">MRP</div>
        <div className="info-value stock-num">{firstBalance.product_mrp ? money(firstBalance.product_mrp) : '-'}</div>
      </div>
      <div className="info-card">
        <div className="info-label">Total Stock</div>
        <div className="info-value stock-num"><strong>{formatQuantityWithUnit(totalStock, firstBalance.product_base_unit)}</strong></div>
        {totalStockMasterBoxView && (
          <div className="info-sub">{totalStockMasterBoxView}</div>
        )}
      </div>
      <div className="info-card">
        <div className="info-label">Total Value</div>
        <div className="info-value stock-num"><strong>{money(totalValue)}</strong></div>
      </div>
    </div>

    <h2 className="inv-section-title">Stock by Warehouse</h2>
    <div className="table-frame stock-block">
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Warehouse</th>
              <th className="stock-num">Quantity</th>
              <th className="stock-num">Avg Cost</th>
              <th className="stock-num">Value</th>
            </tr>
          </thead>
          <tbody>
            {productRows.map((balance) => (
              <tr key={balance.id}>
                <td><strong>{balance.warehouse_name}</strong></td>
                <td className="stock-num">{formatQuantityWithUnit(balance.quantity_on_hand, balance.product_base_unit)}</td>
                <td className="stock-num">{money(balance.average_cost)}</td>
                <td className="stock-num"><strong>{money(Number(balance.quantity_on_hand) * Number(balance.average_cost))}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>

    <h2 className="inv-section-title">Stock Movements</h2>
    <div className="table-frame">
      <div className="table-meta">
        <span>{movementsBusy ? 'Loading movements...' : `${total} movement${total === 1 ? '' : 's'}`}</span>
      </div>
      {movementsBusy ? <div className="loading-state"><Spinner label="Loading movements..." /></div> : movements.length === 0 ? (
        <EmptyState icon="file" title="No stock movements recorded for this product." />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Date/Time</th>
                <th>Type</th>
                <th>Reference</th>
                <th>Warehouse</th>
                <th className="stock-num">Qty Change</th>
                <th className="stock-num">Unit Cost</th>
                <th>User</th>
              </tr>
            </thead>
            <tbody>
              {movements.filter((movement) => Number(movement.product) === requestedId).map((movement) => {
                const isReversal = movement.movement_type.includes('REVERSAL')
                const increase = Number(movement.quantity_change) >= 0
                return (
                  <tr key={movement.id} className={isReversal ? 'archived-row' : ''}>
                    <td>{new Date(movement.created_at).toLocaleString('en-IN')}</td>
                    <td>
                      <span className={isReversal ? 'state-cancelled' : 'type-chip'}>
                        {MOVEMENT_LABELS[movement.movement_type] || movement.movement_type}
                      </span>
                    </td>
                    <td><code>{movement.reference || '-'}</code></td>
                    <td>{movement.warehouse_name}</td>
                    <td className={`stock-num ${increase ? 'qty-in' : 'qty-out'}`}>
                      <strong>{increase ? '+' : ''}{formatQuantity(movement.quantity_change, 'piece')}</strong>
                    </td>
                    <td className="stock-num">{movement.unit_cost ? money(movement.unit_cost) : '-'}</td>
                    <td>{movement.created_by_username || '-'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} count={total} pageSize={25} onPageChange={setPage} />
    </div>
  </section>
}
