import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiForbiddenMessage } from '../../api/client'
import { fetchCustomerSalesReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import ReportFilters, { MetricCard, ReportEmpty, ReportSummary, useReportRange, startOfMonth, today } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// POSTED invoices grouped by customer; outstanding is the customer
// model's authoritative all-time balance.
export default function CustomerSalesReportPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: startOfMonth(), initialTo: today() })

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchCustomerSalesReport({ from: range.from, to: range.to })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiForbiddenMessage(err, 'view the customer sales report', 'loading customer sales report')) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range])

  return <section className="page-section">
    <PageHeader eyebrow="Reports / relationships" title="Customer Sales" subtitle="POSTED sales by customer. Outstanding is the customer account's authoritative all-time balance." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={apply} />

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${report ? report.invoice_count : 0} posted invoice${report?.invoice_count === 1 ? '' : 's'} · ${range.from} → ${range.to}`}</ReportSummary>

      {report && <div className="metric-grid">
        <MetricCard label="Total sales" value={money(report.total_sales)} />
        <MetricCard label="Payments received" value={money(report.payment_amount)} hint={`${report.payment_count} payment(s) in period`} />
      </div>}

      {report && (report.by_customer.length === 0
        ? <ReportEmpty>No posted sales in this period.</ReportEmpty>
        : <div className="table-scroll"><table>
          <thead><tr><th>Customer</th><th className="num">Invoices</th><th className="num">Sales value</th><th className="num">Outstanding (all-time)</th><th aria-label="Actions" /></tr></thead>
          <tbody>{report.by_customer.map((row) => <tr key={row.customer_id || 'walk-in'}>
            <td><strong>{row.is_walk_in ? 'Walk-in customer' : row.customer_name}</strong>{row.is_walk_in && <small>Cash sale without account</small>}</td>
            <td className="num">{row.invoice_count}</td>
            <td className="num">{money(row.sales_value)}</td>
            <td className="num">{row.outstanding_balance != null ? <strong className={Number(row.outstanding_balance) > 0 ? 'balance due' : ''}>{money(row.outstanding_balance)}</strong> : '—'}</td>
            <td>{row.customer_id && <Link className="btn btn-link btn-sm" to={`/customers/${row.customer_id}`}>View</Link>}</td>
          </tr>)}</tbody>
        </table></div>)}
    </div>
  </section>
}
