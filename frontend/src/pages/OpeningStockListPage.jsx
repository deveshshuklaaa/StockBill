import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchOpeningStocks } from '../api/openingStock'
import { fetchWarehouses } from '../api/warehouses'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Icon, PageHeader, Pagination, Spinner } from '../components/ui'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useAuth } from '../context/AuthContext'
import { formatQuantityWithUnit } from '../utils/format'

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

const REASONS = [
  'Inventory Initialization',
  'Physical Count',
  'Pre-existing Stock',
  'Other',
]

export default function OpeningStockListPage() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [openingStocks, setOpeningStocks] = useState([])
  const [warehouses, setWarehouses] = useState([])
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
    fetchWarehouses({ is_active: 'true' })
      .then((data) => setWarehouses(Array.isArray(data) ? data : data?.results || []))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const requestId = ++latestLoad.current
    setBusy(true)
    setError('')
    fetchOpeningStocks({
      page,
      warehouse: warehouseFilter,
      reason: reasonFilter,
      from: fromDate,
      to: toDate,
      search,
    })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setOpeningStocks(Array.isArray(data) ? data : data.results || [])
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
  }, [page, warehouseFilter, reasonFilter, fromDate, toDate, search])

  const filtersActive = search || warehouseFilter || reasonFilter || fromDate || toDate

  function resetFilters() {
    setSearchInput('')
    setWarehouseFilter('')
    setReasonFilter('')
    setFromDate('')
    setToDate('')
    setPage(1)
  }

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Inventory Operations"
        title="Opening Stock"
        subtitle="Initial physical stock initialized before StockBill tracking began."
        actions={isAdmin && (
          <Link className="btn btn-primary" to="/inventory/opening-stock/new" id="btn-new-opening-stock">
            <Icon name="plus" size={16} /> New Opening Stock
          </Link>
        )}
      />

      <StatusMessage type="error">{error}</StatusMessage>

      <div className="table-frame">
        <div className="table-meta">
          <span>
            {busy
              ? 'Loading opening stock...'
              : `${total} record${total === 1 ? '' : 's'}`}
          </span>
        </div>
        <div className="inv-filter-bar">
          <label className="filter-field">
            <Icon name="search" size={14} /> Search
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Number, product, SKU, note..."
              aria-label="Search opening stock"
            />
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
              <option value="">All Warehouses</option>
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
              <option value="">All Reasons</option>
              {REASONS.map((r) => (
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

          {filtersActive && (
            <button type="button" className="btn btn-ghost btn-sm filter-reset" onClick={resetFilters}>
              <Icon name="x" size={14} /> Reset
            </button>
          )}
        </div>

        {busy ? (
          <div className="loading-state"><Spinner label="Loading opening stock records..." /></div>
        ) : openingStocks.length === 0 ? (
          <EmptyState
            icon="box"
            title={filtersActive ? 'No opening stock records match your filters.' : 'No opening stock entries recorded yet.'}
            body={filtersActive ? 'Try different filters or reset them.' : 'Record the stock you already hold to start tracking it in StockBill.'}
            action={!filtersActive && isAdmin ? <Link className="btn btn-primary" to="/inventory/opening-stock/new"><Icon name="plus" size={16} /> New Opening Stock</Link> : null}
          />
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Number</th>
                  <th>Date</th>
                  <th>Product</th>
                  <th>Warehouse</th>
                  <th className="stock-num">Entered Quantity</th>
                  <th className="stock-num">Base Quantity</th>
                  <th className="stock-num">Cost / Piece</th>
                  <th className="stock-num">Opening Value</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {openingStocks.map((record) => (
                  <tr key={record.id}>
                    <td>
                      <Link className="stock-link" to={`/inventory/opening-stock/${record.id}`}>
                        {record.opening_stock_number}
                      </Link>
                    </td>
                    <td>{record.effective_date}</td>
                    <td>
                      <strong>{record.product_name}</strong>
                      {record.product_sku && (
                        <span className="stock-meta">SKU: {record.product_sku}</span>
                      )}
                    </td>
                    <td>
                      {record.warehouse_name} (<code>{record.warehouse_code}</code>)
                    </td>
                    <td className="stock-num">
                      {formatQuantityWithUnit(record.quantity, record.unit)}
                      {record.unit === 'master box' && record.conversion_factor > 1 && (
                        <span className="stock-meta">× {record.conversion_factor} pcs/box</span>
                      )}
                    </td>
                    <td className="stock-num">
                      <strong>{Number(record.base_quantity).toLocaleString('en-IN')} pcs</strong>
                    </td>
                    <td className="stock-num">{money(record.cost_per_piece)}</td>
                    <td className="stock-num">
                      <strong>{money(record.opening_value)}</strong>
                    </td>
                    <td>
                      <span className="type-chip">{record.reason}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination page={page} count={total} pageSize={25} onPageChange={setPage} />
      </div>
    </section>
  )
}
