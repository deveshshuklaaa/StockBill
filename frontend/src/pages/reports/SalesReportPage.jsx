import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { fetchAllCustomers } from '../../api/customers'
import { fetchSalesReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import ReportFilters, { FilterSelect, MetricCard, ReportSummary, useReportRange, startOfMonth, today } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// POSTED invoices only; DRAFT/CANCELLED excluded from active sales.
export default function SalesReportPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [customers, setCustomers] = useState([])
  const [customer, setCustomer] = useState('')
  const [paymentType, setPaymentType] = useState('')
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: startOfMonth(), initialTo: today() })
  const [filters, setFilters] = useState({ customer: '', paymentType: '' })

  useEffect(() => {
    fetchAllCustomers().then(setCustomers).catch(() => {})
  }, [])

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchSalesReport({ from: range.from, to: range.to, customer: filters.customer, paymentType: filters.paymentType })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range, filters])

  function applyAll() {
    apply()
    setFilters({ customer, paymentType })
  }

  return <section className="page-section">
    <PageHeader eyebrow="Reports / sales" title="Sales Summary" subtitle="POSTED invoices only — drafts and cancelled sales are excluded from active totals." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={applyAll}>
      <FilterSelect label="Customer"><select value={customer} onChange={(e) => setCustomer(e.target.value)} aria-label="Filter by customer"><option value="">All</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></FilterSelect>
      <FilterSelect label="Payment"><select value={paymentType} onChange={(e) => setPaymentType(e.target.value)} aria-label="Filter by payment type"><option value="">All</option><option value="cash">Cash</option><option value="credit">Credit</option></select></FilterSelect>
    </ReportFilters>

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${report ? report.invoice_count : 0} posted invoice${report?.invoice_count === 1 ? '' : 's'} · ${range.from} → ${range.to}`}</ReportSummary>

      {report && <div className="metric-grid">
        <MetricCard label="Gross sales" value={money(report.gross_sales)} />
        <MetricCard label="Discounts" value={money(report.discounts)} />
        <MetricCard label="Taxable sales" value={money(report.taxable_sales)} />
        <MetricCard label="GST collected" value={money(report.gst)} />
        <MetricCard label="Net sales" value={money(report.net_sales)} />
        <MetricCard label="COGS" value={money(report.cogs)} />
        <MetricCard label="Gross profit" value={money(report.gross_profit)} />
        <MetricCard tone="danger" label="Cancelled sales" value={money(report.cancelled_invoice_value)} hint={`${report.cancelled_invoice_count} invoice(s) excluded`} />
      </div>}
    </div>
  </section>
}
