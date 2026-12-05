import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchDashboard, fetchSalesReport } from '../api/reports'
import StatusMessage from '../components/StatusMessage'
import { today } from '../components/ReportsShared'
import { CustomersIcon, OrdersIcon, PaymentIcon, PlusIcon, StockIcon } from './icons'
import { Empty, money, ScreenHeader } from './ui'

// The dashboard endpoint returns at most 10 low-stock products.
const LOW_STOCK_LIST_CAP = 10

// Home: today's sales, total dues and low stock from /reports/dashboard/
// (admin). Staff cannot read the dashboard, so they get today's sales
// from the staff-readable sales summary instead.
export default function MobileHome() {
  const [dashboard, setDashboard] = useState(null)
  const [staffSales, setStaffSales] = useState(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    const day = today()
    fetchDashboard({ from: day, to: day })
      .then((data) => { if (!cancelled) setDashboard(data) })
      .catch((err) => {
        if (cancelled) return
        if (err?.response?.status !== 403) { setError(apiErrorMessage(err)); return }
        return fetchSalesReport({ from: day, to: day })
          .then((data) => { if (!cancelled) setStaffSales(data) })
          .catch((salesErr) => { if (!cancelled) setError(apiErrorMessage(salesErr)) })
      })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [])

  const sales = dashboard ? dashboard.today : staffSales
  const lowStock = dashboard?.low_stock || []
  const lowCount = lowStock.length >= LOW_STOCK_LIST_CAP ? `${LOW_STOCK_LIST_CAP}+` : String(lowStock.length)

  return <section className="m-screen">
    <ScreenHeader eyebrow="Today" title="Home" />
    <StatusMessage>{error}</StatusMessage>

    <div className="m-stats">
      <Link to="/invoices" className="m-stat m-stat-hero">
        <span className="m-stat-label">Today's sales</span>
        <strong className="m-stat-value" data-testid="today-sales">{busy ? '…' : sales ? money(sales.net_sales) : '—'}</strong>
        <span className="m-stat-hint">{sales ? `${sales.invoice_count} posted invoice${Number(sales.invoice_count) === 1 ? '' : 's'}` : ' '}</span>
      </Link>
      {dashboard && <>
        <Link to="/customers" className="m-stat">
          <span className="m-stat-label">Outstanding dues</span>
          <strong className="m-stat-value" data-testid="outstanding-dues">{money(dashboard.customer_outstanding_total)}</strong>
          <span className="m-stat-hint">{dashboard.active_customers} active customers</span>
        </Link>
        <Link to="/inventory?low=1" className={lowStock.length ? 'm-stat m-stat-warn' : 'm-stat'}>
          <span className="m-stat-label">Low stock</span>
          <strong className="m-stat-value" data-testid="low-stock-count">{lowCount}</strong>
          <span className="m-stat-hint">{lowStock.length ? 'At or below threshold' : 'All above threshold'}</span>
        </Link>
      </>}
    </div>
    {staffSales && <p className="m-note">Dues and stock alerts are on the admin dashboard.</p>}

    <h2 className="m-section-title">Quick actions</h2>
    <div className="m-actions">
      <Link to="/invoices/new" className="m-action m-action-primary"><PlusIcon /><span>New order</span></Link>
      <Link to="/customers?pay=1" className="m-action"><PaymentIcon /><span>Record payment</span></Link>
      <Link to="/inventory" className="m-action"><StockIcon /><span>Stock</span></Link>
      <Link to="/customers" className="m-action"><CustomersIcon /><span>Customers</span></Link>
    </div>

    {dashboard && <>
      {lowStock.length > 0 && <>
        <h2 className="m-section-title">Running low</h2>
        <ul className="m-list">
          {lowStock.slice(0, 5).map((row) => <li key={row.id} className="m-card m-card-row">
            <span className="m-card-title">{row.name}</span>
            <span className="m-pill m-pill-warn">{Number(row.current_stock).toLocaleString('en-IN')} left</span>
          </li>)}
        </ul>
      </>}
      <h2 className="m-section-title">Recent orders</h2>
      {dashboard.recent_sales?.length ? <ul className="m-list">
        {dashboard.recent_sales.map((row) => <li key={row.id}>
          <Link to={`/invoices/${row.id}`} className="m-card m-card-row">
            <span>
              <span className="m-card-title">{row.customer_name_snapshot || 'Walk-in customer'}</span>
              <span className="m-card-sub">{row.invoice_number}</span>
            </span>
            <strong className="m-amount">{money(row.total_amount)}</strong>
          </Link>
        </li>)}
      </ul> : <Empty><OrdersIcon />No posted orders yet.</Empty>}
    </>}
  </section>
}
