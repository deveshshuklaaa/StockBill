import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { exportInventoryXlsx, fetchInventoryBalances } from '../api/inventory'
import { fetchWarehouses } from '../api/warehouses'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Icon, PageHeader, Pagination, Spinner, StatusBadge } from '../components/ui'
import { useToast } from '../components/Toast'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { formatNetWeight, formatStockWithBoxes } from '../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

function formatAttributes(attributes) {
  if (!attributes || Object.keys(attributes).length === 0) return null
  const parts = []
  const weight = formatNetWeight(attributes.net_weight)
  if (weight) parts.push(weight)
  if (attributes.units_per_master_box) parts.push(`${attributes.units_per_master_box} per M.Box`)
  return parts.join(' · ')
}

export default function InventoryPage() {
  const [inventory, setInventory] = useState([])
  const [warehouses, setWarehouses] = useState([])
  const [warehouseFilter, setWarehouseFilter] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)
  const [prevSearch, setPrevSearch] = useState(search)
  const toast = useToast()
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const latestLoad = useRef(0)

  // A changed (debounced) search term goes back to page 1 in the same render.
  if (prevSearch !== search) { setPrevSearch(search); setPage(1) }

  useEffect(() => {
    fetchWarehouses().then(setWarehouses).catch(() => {})
  }, [])

  useEffect(() => {
    const requestId = ++latestLoad.current
    setBusy(true); setError('')
    fetchInventoryBalances({ page, warehouse: warehouseFilter, search })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setInventory(Array.isArray(data) ? data : data.results || [])
        setTotal(Number(data.count ?? 0))
      })
      .catch((err) => {
        if (requestId !== latestLoad.current) return
        if (err?.response?.status === 404 && page > 1) { setPage(1); return }
        setError(apiErrorMessage(err))
      })
      .finally(() => { if (requestId === latestLoad.current) setBusy(false) })
  }, [page, warehouseFilter, search])

  const hasFilters = Boolean(search || warehouseFilter)

  async function handleExport() {
    setExporting(true)
    try {
      // Same search / warehouse filters the list is showing.
      await exportInventoryXlsx({ warehouse: warehouseFilter, search })
      toast.success('Stock exported to Excel')
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  return <section className="page-section">
    <PageHeader
      eyebrow="Stock management"
      title="Inventory"
      subtitle="Current stock levels, weighted-average cost, and inventory valuation by warehouse."
      actions={<button type="button" className="btn btn-secondary" onClick={handleExport} disabled={exporting} aria-busy={exporting || undefined} aria-label="Export stock to Excel">
        <Icon name="download" size={16} /> {exporting ? 'Exporting...' : 'Export Excel'}
      </button>}
    />
    <StatusMessage>{error}</StatusMessage>

    <div className="table-frame">
      <div className="table-meta">
        <span>{busy ? 'Loading inventory...' : `${total} product${total === 1 ? '' : 's'} in stock`}</span>
      </div>
      <div className="inv-filter-bar">
        <label className="filter-field">
          <Icon name="search" size={14} /> Search
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Product name or SKU"
            aria-label="Search inventory"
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
      </div>
      {busy ? <div className="loading-state"><Spinner label="Loading inventory..." /></div> : inventory.length === 0 ? (
        <EmptyState
          icon="box"
          title={hasFilters ? 'No inventory matches your filters.' : 'No inventory balances recorded yet.'}
          body={hasFilters ? 'Try a different search or warehouse.' : 'Stock appears here after an opening stock entry or a purchase is posted.'}
          action={hasFilters ? null : <Link className="btn btn-primary" to="/inventory/opening-stock/new"><Icon name="plus" size={16} /> New opening stock</Link>}
        />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>SKU</th>
                <th>Category</th>
                <th className="inv-num">MRP</th>
                <th>Warehouse</th>
                <th className="inv-num">Stock</th>
                <th>Unit</th>
                <th className="inv-num">Avg Cost</th>
                <th className="inv-num">Stock Value</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {inventory.map((item) => {
                const stockValue = Number(item.quantity_on_hand) * Number(item.average_cost)
                const attrs = formatAttributes(item.product_attributes)
                const onHand = Number(item.quantity_on_hand)
                const level = onHand <= 0 ? 'OUT_OF_STOCK' : (onHand <= Number(item.product_low_stock_threshold) ? 'LOW_STOCK' : null)
                return (
                  <tr key={item.id} className={!item.product_is_active ? 'archived-row' : ''}>
                    <td>
                      <Link className="inv-product-link" to={`/inventory/${item.product}`}>
                        <strong>{item.product_name}</strong>
                        {attrs && <span className="attribute-summary">{attrs}</span>}
                      </Link>
                    </td>
                    <td><code>{item.product_sku || '-'}</code></td>
                    <td>{item.product_category_name || '-'}</td>
                    <td className="inv-num">{item.product_mrp ? money(item.product_mrp) : '-'}</td>
                    <td>{item.warehouse_name}</td>
                    <td className="inv-num"><strong>{formatStockWithBoxes(item.quantity_on_hand, { base_unit: item.product_base_unit, attributes: item.product_attributes })}</strong></td>
                    <td>{item.product_base_unit}</td>
                    <td className="inv-num">{money(item.average_cost)}</td>
                    <td className="inv-num"><strong>{money(stockValue)}</strong></td>
                    <td>
                      <StatusBadge status={item.product_is_active ? 'ACTIVE' : 'INACTIVE'} />
                      {level && <> <StatusBadge status={level} label={level === 'OUT_OF_STOCK' ? 'Out of stock' : 'Low stock'} /></>}
                    </td>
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
