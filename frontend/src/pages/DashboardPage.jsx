import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiForbiddenMessage } from '../api/client'
import { fetchDashboard } from '../api/reports'
import StatusMessage from '../components/StatusMessage'
import { DateRangeFields, MetricCard, startOfMonth, today } from '../components/ReportsShared'
import { dateRangeErrors } from '../utils/validators'
import { Icon, PageHeader, Spinner, StatusBadge } from '../components/ui'
import { formatQuantity } from '../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// Every number comes from the tested /reports/dashboard endpoint; each
// card links into the corresponding report. No fabricated graphs.
export default function DashboardPage() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [from, setFrom] = useState(startOfMonth())
  const [to, setTo] = useState(today())
  const [range, setRange] = useState({ from: startOfMonth(), to: today() })
  const [showRangeErrors, setShowRangeErrors] = useState(false)

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchDashboard(range)
      .then((d) => { if (!cancelled) setData(d) })
      .catch((err) => { if (!cancelled) setError(apiForbiddenMessage(err, 'view the dashboard', 'loading dashboard')) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range])

  function applyRange(event) {
    event.preventDefault()
    if (Object.keys(dateRangeErrors(from, to)).length > 0) { setShowRangeErrors(true); return }
    setShowRangeErrors(false)
    setRange({ from, to })
  }

  const todayDate = today()
  const todayData = data?.today
  const inventory = data?.inventory
  const period = data?.period

  return <section className="page-section">
    <PageHeader
      eyebrow="Management / overview"
      title="Dashboard"
      subtitle="Concise overview backed by the report endpoints. Click a card for the full report."
      actions={<form className="dashboard-range" onSubmit={applyRange} noValidate aria-label="Dashboard period">
        <DateRangeFields from={from} to={to} onFrom={setFrom} onTo={setTo} showErrors={showRangeErrors} />
        <button type="submit" className="btn btn-secondary"><Icon name="filter" size={16} /> Apply</button>
      </form>}
    />
    <StatusMessage>{error}</StatusMessage>

    {busy && !data && <div className="report-loading"><Spinner label="Loading dashboard..." /></div>}

    {data && <div className="metric-grid dashboard-metrics">
      <MetricCard to={`/reports/sales?from=${todayDate}&to=${todayDate}`} label="Today's sales" value={money(todayData.net_sales)} hint={`${todayData.invoice_count} posted invoice(s)`} />
      <MetricCard to={`/reports/purchases?from=${todayDate}&to=${todayDate}`} label="Today's purchases" value={money(todayData.purchase_value)} hint={`${todayData.purchase_count} posted purchase(s)`} />
      <Link className="metric-card linked" to="/reports/inventory">
        <div className="metric-label">Inventory value</div>
        <div className="metric-value">{money(inventory.total_value)}</div>
        <div className="metric-hint">{inventory.product_count} product(s) in stock</div>
        {Number(data.held_stock?.quantity || 0) > 0 && (
          <div className="metric-hint">Not sellable: {Number(data.held_stock.quantity).toLocaleString('en-IN')} pcs held (Damaged / Quarantine)</div>
        )}
      </Link>
      <MetricCard to="/reports/customers" label="Customer outstanding" value={money(data.customer_outstanding_total)} hint={`${data.active_customers} active customer(s)`} />
      <MetricCard to="/suppliers" label="Active suppliers" value={data.active_suppliers} hint="Payments and balances in each supplier's ledger" />
      <MetricCard to={`/reports/profit?from=${range.from}&to=${range.to}`} label="Gross profit (period)" value={money(period.gross_profit)} hint={`Revenue ${money(period.revenue)} · COGS ${money(period.cogs)}`} />
    </div>}

    {data && (data.low_stock.length > 0 || data.recent_sales.length > 0 || data.recent_purchases.length > 0) && <div className="dashboard-columns">
      {data.low_stock.length > 0 && <div className="table-frame">
        <div className="table-meta"><span>Stock alerts</span><Link className="btn btn-link btn-sm" to="/inventory">Inventory <Icon name="chevron-right" size={14} /></Link></div>
        <div className="table-scroll"><table>
          <thead><tr><th>Product</th><th className="num">On hand</th><th className="num">Threshold</th><th>Status</th></tr></thead>
          <tbody>{data.low_stock.map((row) => <tr key={row.id}>
            <td><strong>{row.name}</strong></td>
            <td className="num">{formatQuantity(row.current_stock, 'piece')}</td>
            <td className="num">{formatQuantity(row.low_stock_threshold, 'piece')}</td>
            <td><StatusBadge status={Number(row.current_stock) <= 0 ? 'OUT_OF_STOCK' : 'LOW_STOCK'} /></td>
          </tr>)}</tbody>
        </table></div>
      </div>}

      {data.recent_sales.length > 0 && <div className="table-frame">
        <div className="table-meta"><span>Recent sales</span><Link className="btn btn-link btn-sm" to="/invoices">Invoices <Icon name="chevron-right" size={14} /></Link></div>
        <div className="table-scroll"><table>
          <thead><tr><th>Invoice</th><th>Customer</th><th className="num">Total</th></tr></thead>
          <tbody>{data.recent_sales.map((row) => <tr key={row.id}>
            <td><Link className="btn btn-link btn-sm" to={`/invoices/${row.id}`}>{row.invoice_number}</Link></td>
            <td>{row.customer_name_snapshot || 'Walk-in customer'}</td>
            <td className="num"><strong>{money(row.total_amount)}</strong></td>
          </tr>)}</tbody>
        </table></div>
      </div>}

      {data.recent_purchases.length > 0 && <div className="table-frame">
        <div className="table-meta"><span>Recent purchases</span><Link className="btn btn-link btn-sm" to="/purchases">Purchases <Icon name="chevron-right" size={14} /></Link></div>
        <div className="table-scroll"><table>
          <thead><tr><th>Purchase</th><th>Supplier</th><th className="num">Total</th></tr></thead>
          <tbody>{data.recent_purchases.map((row) => <tr key={row.id}>
            <td><Link className="btn btn-link btn-sm" to={`/purchases/${row.id}`}>{row.purchase_number || `Draft #${row.id}`}</Link></td>
            <td>{row.supplier_name_snapshot}</td>
            <td className="num"><strong>{money(row.total_amount)}</strong></td>
          </tr>)}</tbody>
        </table></div>
      </div>}

      {data.top_products.length > 0 && <div className="table-frame">
        <div className="table-meta"><span>Top sellers (period)</span><Link className="btn btn-link btn-sm" to={`/reports/top-products?from=${range.from}&to=${range.to}`}>Full ranking <Icon name="chevron-right" size={14} /></Link></div>
        <div className="table-scroll"><table>
          <thead><tr><th>Product</th><th className="num">Qty</th><th className="num">Revenue</th></tr></thead>
          <tbody>{data.top_products.map((row) => <tr key={row.product_id}>
            <td><strong>{row.product_name}</strong></td>
            <td className="num">{formatQuantity(row.total_quantity, 'piece')}</td>
            <td className="num">{money(row.total_revenue)}</td>
          </tr>)}</tbody>
        </table></div>
      </div>}
    </div>}
  </section>
}
