import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { fetchInventoryReport } from '../../api/reports'
import { fetchWarehouses } from '../../api/warehouses'
import StatusMessage from '../../components/StatusMessage'
import { FilterSelect, MetricCard, ReportSummary } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { formatQuantity } from '../../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// Value = InventoryBalance.quantity_on_hand × average_cost (authoritative WAC).
export default function InventoryReportPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [warehouses, setWarehouses] = useState([])
  const [warehouse, setWarehouse] = useState('')
  const [isActive, setIsActive] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)

  useEffect(() => {
    fetchWarehouses().then(setWarehouses).catch(() => {})
  }, [])

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchInventoryReport({ warehouse, isActive, search })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [warehouse, isActive, search])

  return <section className="page-section">
    <PageHeader eyebrow="Reports / inventory" title="Stock Valuation" subtitle="Inventory value = quantity on hand × weighted-average cost, exactly as the inventory service maintains it." />
    <StatusMessage>{error}</StatusMessage>

    <div className="report-filters" role="search" aria-label="Report filters">
      <FilterSelect label="Warehouse"><select value={warehouse} onChange={(e) => setWarehouse(e.target.value)} aria-label="Filter by warehouse"><option value="">All</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></FilterSelect>
      <FilterSelect label="Status"><select value={isActive} onChange={(e) => setIsActive(e.target.value)} aria-label="Filter by status"><option value="">All</option><option value="true">Active</option><option value="false">Archived</option></select></FilterSelect>
      <FilterSelect label="Search"><input type="search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Product name or SKU" aria-label="Search products" /></FilterSelect>
    </div>

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${report ? report.product_count : 0} product${report?.product_count === 1 ? '' : 's'} in stock`}</ReportSummary>

      {report && <div className="metric-grid">
        <MetricCard label="Quantity on hand" value={formatQuantity(report.quantity_on_hand, 'piece')} />
        <MetricCard label="Total inventory value" value={money(report.total_value)} hint="At weighted-average cost" />
        {Number(report.held_quantity_on_hand || 0) > 0 && <>
          <MetricCard label="Sellable stock" value={formatQuantity(report.sellable_quantity_on_hand, 'piece')} hint={money(report.sellable_value)} />
          <MetricCard label="Held, not sellable" value={formatQuantity(report.held_quantity_on_hand, 'piece')} hint="Damaged / Quarantine, awaiting supplier replacement" />
        </>}
      </div>}

      {report && report.by_warehouse.length > 0 && <div className="table-scroll"><table>
        <thead><tr><th>Warehouse</th><th className="num">Products</th><th className="num">Quantity</th><th className="num">Value (WAC)</th></tr></thead>
        <tbody>{report.by_warehouse.map((row) => <tr key={row.warehouse_id}>
          <td><strong>{row.warehouse_name}</strong><small>{row.warehouse_code}{row.is_sellable === false ? ' · not sellable' : ''}</small></td>
          <td className="num">{row.product_count}</td>
          <td className="num">{formatQuantity(row.quantity, 'piece')}</td>
          <td className="num"><strong>{money(row.value)}</strong></td>
        </tr>)}</tbody>
      </table></div>}
    </div>
  </section>
}
