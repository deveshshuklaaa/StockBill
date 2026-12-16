import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchWarehouses } from '../api/purchases'
import { fetchTransfers } from '../api/transfers'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Icon, PageHeader, Pagination, Spinner, StatusBadge } from '../components/ui'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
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
      <span className="stock-meta">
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

  const hasFilters = Boolean(warehouseFilter || reasonFilter || fromDate || toDate || search)

  const handleResetFilters = () => {
    setWarehouseFilter('')
    setReasonFilter('')
    setFromDate('')
    setToDate('')
    setSearchInput('')
    setPage(1)
  }

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Inventory / warehouse transfers"
        title="Warehouse transfers"
        subtitle="Stock moved between warehouses at average cost. Company stock and value stay the same."
        actions={isAdmin && (
          <Link className="btn btn-primary" to="/inventory/transfers/new">
            <Icon name="truck" size={16} /> New transfer
          </Link>
        )}
      />

      <StatusMessage>{error}</StatusMessage>

      <div className="table-frame">
        <div className="table-meta">
          <span>{busy ? 'Loading transfers...' : `${total} transfer${total === 1 ? '' : 's'}`}</span>
        </div>
        <div className="inv-filter-bar">
          <label className="filter-field">
            <Icon name="search" size={14} /> Search
            <input
              type="search"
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
          {hasFilters && (
            <button type="button" className="btn btn-ghost btn-sm filter-reset" onClick={handleResetFilters}>
              <Icon name="x" size={14} /> Reset
            </button>
          )}
        </div>

        {busy ? (
          <div className="loading-state"><Spinner label="Loading warehouse transfers..." /></div>
        ) : transfers.length === 0 ? (
          <EmptyState
            icon="truck"
            title={hasFilters ? 'No transfers match your filters.' : 'No warehouse transfers yet.'}
            body={hasFilters ? 'Try different filters or reset them.' : 'Move stock between warehouses with a new transfer.'}
            action={!hasFilters && isAdmin ? <Link className="btn btn-primary" to="/inventory/transfers/new"><Icon name="truck" size={16} /> New transfer</Link> : null}
          />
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
                  <th className="stock-num">Pieces</th>
                  <th className="stock-num">Value</th>
                  <th>Reason</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((item) => (
                  <tr key={item.id}>
                    <td className="nowrap">
                      <Link className="stock-link" to={`/inventory/transfers/${item.id}`}>
                        {item.transfer_number}
                      </Link>
                    </td>
                    <td className="nowrap">{item.effective_date}</td>
                    <td>
                      <ProductsSummary lines={item.line_items || []} />
                    </td>
                    <td className="nowrap">{item.source_warehouse_name}</td>
                    <td className="nowrap">{item.destination_warehouse_name}</td>
                    <td className="nowrap stock-num">{formatQuantityWithUnit(item.total_base_quantity, 'piece')}</td>
                    <td className="nowrap stock-num">
                      <strong>{money(item.transfer_value)}</strong>
                    </td>
                    <td>{item.reason}</td>
                    <td><StatusBadge status={item.status || 'COMPLETED'} /></td>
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
