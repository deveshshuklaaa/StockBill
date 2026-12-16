import { useEffect, useRef, useState } from 'react'
import { apiErrorMessage } from '../api/client'
import { fetchStockLedger } from '../api/inventory'
import { fetchWarehouses } from '../api/warehouses'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Icon, PageHeader, Pagination, Spinner } from '../components/ui'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { formatQuantity } from '../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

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
  STOCK_ADJUSTMENT_IN: 'Stock Adjustment In',
  STOCK_ADJUSTMENT_OUT: 'Stock Adjustment Out',
  TRANSFER_IN: 'Transfer In',
  TRANSFER_OUT: 'Transfer Out',
}

export default function StockLedgerPage() {
  const [movements, setMovements] = useState([])
  const [warehouses, setWarehouses] = useState([])
  const [warehouseFilter, setWarehouseFilter] = useState('')
  const [movementTypeFilter, setMovementTypeFilter] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)
  const [prevSearch, setPrevSearch] = useState(search)
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const latestLoad = useRef(0)

  // A changed (debounced) search term goes back to page 1 in the same render.
  if (prevSearch !== search) { setPrevSearch(search); setPage(1) }

  useEffect(() => {
    fetchWarehouses().then(setWarehouses).catch(() => {})
  }, [])

  useEffect(() => {
    const requestId = ++latestLoad.current
    setBusy(true); setError('')
    fetchStockLedger({ page, warehouse: warehouseFilter, movement_type: movementTypeFilter, reference: search })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setMovements(Array.isArray(data) ? data : data.results || [])
        setTotal(Number(data.count ?? 0))
      })
      .catch((err) => {
        if (requestId !== latestLoad.current) return
        if (err?.response?.status === 404 && page > 1) { setPage(1); return }
        setError(apiErrorMessage(err))
      })
      .finally(() => { if (requestId === latestLoad.current) setBusy(false) })
  }, [page, warehouseFilter, movementTypeFilter, search])

  const hasFilters = Boolean(search || warehouseFilter || movementTypeFilter)

  return <section className="page-section">
    <PageHeader
      eyebrow="Stock management / movement history"
      title="Stock Ledger"
      subtitle="Complete history of all stock movements across products and warehouses."
    />
    <StatusMessage>{error}</StatusMessage>

    <div className="table-frame">
      <div className="table-meta">
        <span>{busy ? 'Loading movements...' : `${total} movement${total === 1 ? '' : 's'}`}</span>
      </div>
      <div className="inv-filter-bar">
          <label className="filter-field">
            <Icon name="search" size={14} /> Reference
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="PI no, invoice no"
              aria-label="Search by reference"
            />
          </label>
          <label className="filter-field">
            Warehouse
            <select
              value={warehouseFilter}
              onChange={(e) => { setWarehouseFilter(e.target.value); setPage(1) }}
              aria-label="Filter by warehouse"
            >
              <option value="">All</option>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </label>
          <label className="filter-field">
            Movement Type
            <select
              value={movementTypeFilter}
              onChange={(e) => { setMovementTypeFilter(e.target.value); setPage(1) }}
              aria-label="Filter by movement type"
            >
              <option value="">All</option>
              {Object.entries(MOVEMENT_LABELS).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </label>
      </div>
      {busy ? <div className="loading-state"><Spinner label="Loading movements..." /></div> : movements.length === 0 ? (
        <EmptyState
          icon="file"
          title={hasFilters ? 'No movements match your filters.' : 'No stock movements recorded yet.'}
          body={hasFilters ? 'Try a different reference, warehouse or movement type.' : 'Movements appear here as soon as stock is purchased, sold, adjusted or transferred.'}
        />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Date/Time</th>
                <th>Product</th>
                <th>SKU</th>
                <th>Type</th>
                <th>Reference</th>
                <th>Warehouse</th>
                <th className="stock-num">Qty Change</th>
                <th className="stock-num">Unit Cost</th>
                <th>User</th>
              </tr>
            </thead>
            <tbody>
              {movements.map((movement) => {
                const isReversal = movement.movement_type.includes('REVERSAL')
                const increase = Number(movement.quantity_change) >= 0
                return (
                  <tr key={movement.id} className={isReversal ? 'archived-row' : ''}>
                    <td>{new Date(movement.created_at).toLocaleString('en-IN')}</td>
                    <td><strong>{movement.product_name}</strong></td>
                    <td><code>{movement.product_sku || '-'}</code></td>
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
