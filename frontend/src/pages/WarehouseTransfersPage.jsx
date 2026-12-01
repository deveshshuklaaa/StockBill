import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchWarehouses } from '../api/purchases'
import { fetchTransfers } from '../api/transfers'
import StatusMessage from '../components/StatusMessage'
import { useAuth } from '../context/AuthContext'
import { formatQuantityWithUnit } from '../utils/format'

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const REASONS_ALL = [
  'Stock Replenishment',
  'Inter-branch Transfer',
  'Order Fulfillment',
  'Excess Stock Rebalancing',
  'Other',
]

// "Parle-G, Soya Snax +3 more" with the product count underneath.
function ProductsSummary({ lines }) {
  const names = lines.map((l) => l.product_name)
  const shown = names.slice(0, 2).join(', ')
  const more = names.length - 2
  return (
    <div>
      <strong>
        {shown || '—'}
        {more > 0 ? ` +${more} more` : ''}
      </strong>
      <span className="field-help">
        {lines.length === 1
          ? lines[0].product_sku || '1 product'
          : `${lines.length} products`}
      </span>
    </div>
  )
}

export default function WarehouseTransfersPage() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [transfers, setTransfers] = useState([])
  const [warehouses, setWarehouses] = useState([])
  const [warehouseFilter, setWarehouseFilter] = useState('')
  const [reasonFilter, setReasonFilter] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [hasNext, setHasNext] = useState(false)
  const [hasPrevious, setHasPrevious] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const latestLoad = useRef(0)

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    fetchWarehouses()
      .then((data) => setWarehouses(data || []))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const requestId = ++latestLoad.current
    setBusy(true)
    setError('')
    fetchTransfers({
      page,
      warehouse: warehouseFilter,
      reason: reasonFilter,
      from: fromDate,
      to: toDate,
      search,
    })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setTransfers(Array.isArray(data) ? data : data.results || [])
        setTotal(Number(data.count ?? 0))
        setHasNext(Boolean(data.next))
        setHasPrevious(Boolean(data.previous))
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

  const totalPages = Math.max(1, Math.ceil(total / 25))

  const handleResetFilters = () => {
    setWarehouseFilter('')
    setReasonFilter('')
    setFromDate('')
    setToDate('')
    setSearchInput('')
    setSearch('')
    setPage(1)
  }

  return (
    <section className="page-section">
      <header className="page-header">
        <div>
          <p className="eyebrow">Inventory / warehouse transfers</p>
          <h1>Warehouse transfers</h1>
          <p className="page-subtitle">
            Stock moved between warehouses at average cost. Company stock and value stay the same.
          </p>
        </div>
        {isAdmin && (
          <Link className="primary-button" to="/inventory/transfers/new">
            New transfer
          </Link>
        )}
      </header>

      <StatusMessage>{error}</StatusMessage>

      <div className="table-frame">
        <div className="table-meta">
          <span>{busy ? 'Loading transfers...' : `${total} transfer${total === 1 ? '' : 's'}`}</span>
          <div className="filter-row report-filters">
            <label className="filter-field">
              Search
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="TRF no, product, warehouse"
                aria-label="Search transfers"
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
                <option value="">All</option>
                {warehouses.map((wh) => (
                  <option key={wh.id} value={wh.id}>
                    {wh.name}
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
                aria-label="From date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value)
                  setPage(1)
                }}
              />
            </label>
            <label className="filter-field">
              To
              <input
                type="date"
                aria-label="To date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value)
                  setPage(1)
                }}
              />
            </label>
            {(warehouseFilter || reasonFilter || fromDate || toDate || search) && (
              <button type="button" className="text-button" onClick={handleResetFilters}>
                Reset
              </button>
            )}
          </div>
        </div>

        {busy ? (
          <div className="empty-state">Loading warehouse transfers...</div>
        ) : transfers.length === 0 ? (
          <div className="empty-state">
            {warehouseFilter || reasonFilter || fromDate || toDate || search
              ? 'No transfers match your filters.'
              : 'No warehouse transfers yet. Move stock between warehouses with a new transfer.'}
          </div>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Transfer</th>
                  <th>Date</th>
                  <th>Products</th>
                  <th>From</th>
                  <th>To</th>
                  <th>Pieces</th>
                  <th>Value</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((item) => (
                  <tr key={item.id}>
                    <td className="nowrap">
                      <Link className="text-button" to={`/inventory/transfers/${item.id}`}>
                        <strong>{item.transfer_number}</strong>
                      </Link>
                    </td>
                    <td className="nowrap">{item.effective_date}</td>
                    <td>
                      <ProductsSummary lines={item.line_items || []} />
                    </td>
                    <td className="nowrap">{item.source_warehouse_name}</td>
                    <td className="nowrap">{item.destination_warehouse_name}</td>
                    <td className="nowrap">{formatQuantityWithUnit(item.total_base_quantity, 'piece')}</td>
                    <td className="nowrap">
                      <strong>{money(item.transfer_value)}</strong>
                    </td>
                    <td>{item.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="table-meta pager" role="navigation" aria-label="Transfer pagination">
          <button
            type="button"
            className="pager-button"
            disabled={!hasPrevious || busy}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            ← Previous
          </button>
          <span>
            Page {page} of {totalPages}
            {total > 0 ? ` · ${total} transfer${total === 1 ? '' : 's'}` : ''}
          </span>
          <button
            type="button"
            className="pager-button"
            disabled={!hasNext || busy}
            onClick={() => setPage((p) => p + 1)}
          >
            Next →
          </button>
        </div>
      </div>
    </section>
  )
}
