import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { fetchAllSuppliers } from '../../api/suppliers'
import { fetchPurchaseReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import ReportFilters, { FilterSelect, MetricCard, ReportSummary, useReportRange, startOfMonth, today } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// POSTED purchases at posting-time snapshots; cancelled excluded.
export default function PurchaseReportPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [suppliers, setSuppliers] = useState([])
  const [supplier, setSupplier] = useState('')
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: startOfMonth(), initialTo: today() })
  const [supplierFilter, setSupplierFilter] = useState('')

  useEffect(() => {
    fetchAllSuppliers().then(setSuppliers).catch(() => {})
  }, [])

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchPurchaseReport({ from: range.from, to: range.to, supplier: supplierFilter })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range, supplierFilter])

  function applyAll() {
    apply()
    setSupplierFilter(supplier)
  }

  return <section className="page-section">
    <PageHeader eyebrow="Reports / purchasing" title="Purchase Summary" subtitle="POSTED purchases at posting-time values — never current cost or WAC. Cancelled purchases are excluded from active totals." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={applyAll} fromLabel="From Date" toLabel="To Date">
      <FilterSelect label="Supplier"><select value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label="Filter by supplier"><option value="">All</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></FilterSelect>
    </ReportFilters>

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${report ? report.purchase_count : 0} posted purchase${report?.purchase_count === 1 ? '' : 's'} · ${range.from} → ${range.to}`}</ReportSummary>

      {report && <div className="metric-grid">
        <MetricCard label="Taxable purchases" value={money(report.taxable_purchases)} />
        <MetricCard label="Input GST" value={money(report.gst)} />
        <MetricCard label="Total purchase value" value={money(report.total_purchase_value)} />
        <MetricCard tone="danger" label="Cancelled purchases" value={money(report.cancelled_purchase_value)} hint={`${report.cancelled_purchase_count} purchase(s) excluded`} />
      </div>}

      {report && report.by_supplier.length > 0 && <div className="table-scroll"><table>
        <thead><tr><th>Supplier</th><th className="num">Purchases</th><th className="num">Taxable</th><th className="num">GST</th><th className="num">Total</th></tr></thead>
        <tbody>{report.by_supplier.map((row) => <tr key={row.supplier_id}>
          <td><strong>{row.supplier_name}</strong></td>
          <td className="num">{row.invoice_count}</td>
          <td className="num">{money(row.taxable_total)}</td>
          <td className="num">{money(row.gst_total)}</td>
          <td className="num"><strong>{money(row.purchase_total)}</strong></td>
        </tr>)}</tbody>
      </table></div>}
    </div>
  </section>
}
