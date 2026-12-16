import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchAdjustments } from '../api/adjustments'
import { apiErrorMessage } from '../api/client'
import { fetchWarehouses } from '../api/purchases'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Icon, PageHeader, Pagination, Spinner } from '../components/ui'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useAuth } from '../context/AuthContext'
import { formatQuantityWithUnit } from '../utils/format'

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
}

// Direction pills reuse the shared status badge tones: IN = success, OUT = danger.
const TYPE_BADGE = {
  STOCK_ADJUSTMENT_IN: 'status-badge status-badge-success',
  STOCK_ADJUSTMENT_OUT: 'status-badge status-badge-danger',
}

const REASONS_ALL = [
  'Physical Count Increase',
  'Found Stock',
  'Physical Count Decrease',
  'Damaged',
  'Expired',
  'Missing/Short',
  'Other',
]

export default function StockAdjustmentsPage() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const [adjustments, setAdjustments] = useState([])
  const [warehouses, setWarehouses] = useState([])
  const [typeFilter, setTypeFilter] = useState('')
  const [warehouseFilter, setWarehouseFilter] = useState('')
  const [reasonFilter, setReasonFilter] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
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
    fetchWarehouses()
      .then((data) => setWarehouses(data || []))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const requestId = ++latestLoad.current
    setBusy(true)
    setError('')
    fetchAdjustments({
      page,
      type: typeFilter,
      warehouse: warehouseFilter,
      reason: reasonFilter,
      from: fromDate,
      to: toDate,
      search,
    })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setAdjustments(Array.isArray(data) ? data : data.results || [])
        setTotal(Number(data.count ?? 0))
      })
      .catch((err) => {
        if (requestId !== latestLoad.current) return
        if (err?.response?.status === 404 && page > 1) {
          setPage(1)
          return
        }
        setError(apiErrorMessage(err))
      })
      .finally(() => {
        if (requestId === latestLoad.current) setBusy(false)
      })
  }, [page, typeFilter, warehouseFilter, reasonFilter, fromDate, toDate, search])

  const hasFilters = Boolean(search || typeFilter || warehouseFilter || reasonFilter || fromDate || toDate)

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Inventory Operations"
        title="Stock Adjustments"
        subtitle="Controlled physical inventory corrections, stock counts, damages, and write-offs."
        actions={isAdmin && (
          <Link className="btn btn-primary" to="/inventory/adjustments/new">
            <Icon name="plus" size={16} /> New Adjustment
          </Link>
        )}
      />
      <StatusMessage>{error}</StatusMessage>

      <div className="table-frame">
        <div className="table-meta">
          <span>
            {busy ? 'Loading adjustments...' : `${total} adjustment${total === 1 ? '' : 's'}`}
          </span>
        </div>
        <div className="inv-filter-bar">
            <label className="filter-field">
              <Icon name="search" size={14} /> Search
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="ADJ no, product, note..."
                aria-label="Search adjustments"
              />
            </label>
            <label className="filter-field">
              Type
              <select
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value)
                  setPage(1)
                }}
                aria-label="Filter by type"
              >
                <option value="">All</option>
                <option value="STOCK_ADJUSTMENT_IN">+ Increase (IN)</option>
                <option value="STOCK_ADJUSTMENT_OUT">- Decrease (OUT)</option>
              </select>
            </label>
            <label className="filter-field">
              Warehouse
              <select
                value={warehouseFilter}
                onChange={(e) => {
                  setWarehouseFilter(e.target.value)
                  setPage(1)
                }}
                aria-label="Filter by warehouse"
              >
                <option value="">All</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              Reason
              <select
                value={reasonFilter}
                onChange={(e) => {
                  setReasonFilter(e.target.value)
                  setPage(1)
                }}
                aria-label="Filter by reason"
              >
                <option value="">All</option>
                {REASONS_ALL.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              From
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value)
                  setPage(1)
                }}
                aria-label="From date"
              />
            </label>
            <label className="filter-field">
              To
              <input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value)
                  setPage(1)
                }}
                aria-label="To date"
              />
            </label>
        </div>

        {busy ? (
          <div className="loading-state"><Spinner label="Loading adjustments..." /></div>
        ) : adjustments.length === 0 ? (
          <EmptyState
            icon="file"
            title={hasFilters ? 'No adjustments match your filters.' : 'No stock adjustments recorded yet.'}
            body={hasFilters ? 'Try different filters or a wider date range.' : 'Record a stock count, damage or write-off to see it here.'}
            action={!hasFilters && isAdmin ? <Link className="btn btn-primary" to="/inventory/adjustments/new"><Icon name="plus" size={16} /> New Adjustment</Link> : null}
          />
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Adjustment No.</th>
                  <th>Date</th>
                  <th>Product</th>
                  <th>Warehouse</th>
                  <th>Type</th>
                  <th className="stock-num">Entered Qty</th>
                  <th className="stock-num">Base Pieces</th>
                  <th className="stock-num">Unit Cost</th>
                  <th className="stock-num">Value</th>
                  <th>Reason</th>
                  <th>Created By</th>
                </tr>
              </thead>
              <tbody>
                {adjustments.map((adj) => {
                  const isIn = adj.adjustment_type === 'STOCK_ADJUSTMENT_IN'
                  return (
                    <tr key={adj.id}>
                      <td>
                        <Link to={`/inventory/adjustments/${adj.id}`}>
                          <strong>{adj.adjustment_number}</strong>
                        </Link>
                      </td>
                      <td>{adj.effective_date}</td>
                      <td>
                        <div>
                          <strong>{adj.product_name}</strong>
                          {adj.product_sku && (
                            <span className="stock-meta">
                              SKU: {adj.product_sku}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>{adj.warehouse_name}</td>
                      <td>
                        <span className={TYPE_BADGE[adj.adjustment_type] || 'type-chip'}>
                          {isIn ? '+ IN' : '- OUT'}
                        </span>
                      </td>
                      <td className="stock-num">
                        {formatQuantityWithUnit(adj.quantity, adj.unit)}
                      </td>
                      <td className="stock-num">
                        <strong>{formatQuantityWithUnit(adj.base_quantity, 'piece')}</strong>
                      </td>
                      <td className="stock-num">
                        {money(adj.cost_per_base_unit_snapshot)}
                      </td>
                      <td className="stock-num">
                        <strong>{money(adj.adjustment_value)}</strong>
                      </td>
                      <td>
                        <span>{adj.reason}</span>
                        {adj.note && (
                          <span className="stock-meta">
                            {adj.note}
                          </span>
                        )}
                      </td>
                      <td>{adj.created_by_username || '-'}</td>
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
  )
}
