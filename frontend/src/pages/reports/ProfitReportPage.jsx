import { useEffect, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchProfitReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import ReportFilters, { MetricCard, ReportEmpty, ReportSummary, useReportRange, startOfMonth, today } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// Revenue − historical COGS snapshots = gross profit. Admin only.
export default function ProfitReportPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: startOfMonth(), initialTo: today() })

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchProfitReport({ from: range.from, to: range.to })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiForbiddenMessage(err, 'view the profit report', 'loading profit report')) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range])

  return <section className="page-section">
    <PageHeader eyebrow="Reports / finance" title="Profit & Margin" subtitle="Gross profit = POSTED revenue − historical COGS snapshots. Cancelled sales and drafts are excluded; today's cost never restates old sales." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={apply} />

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${range.from} → ${range.to}`}</ReportSummary>

      {report && <div className="metric-grid">
        <MetricCard label="Revenue" value={money(report.revenue)} />
        <MetricCard label="Cost of goods sold" value={money(report.cogs)} hint="Historical snapshots" />
        <MetricCard label="Gross profit" value={money(report.gross_profit)} />
        <MetricCard label="Gross margin" value={report.gross_margin_percent != null ? `${report.gross_margin_percent}%` : '—'} />
      </div>}

      {report && (report.by_product.length === 0
        ? <ReportEmpty>No posted sales in this period.</ReportEmpty>
        : <div className="table-scroll"><table>
          <thead><tr><th>Product</th><th className="num">Revenue</th><th className="num">COGS</th><th className="num">Gross profit</th></tr></thead>
          <tbody>{report.by_product.map((row) => <tr key={row.product_id}>
            <td><strong>{row.product_name}</strong></td>
            <td className="num">{money(row.revenue)}</td>
            <td className="num">{money(row.cogs)}</td>
            <td className="num"><strong>{money(row.gross_profit)}</strong></td>
          </tr>)}</tbody>
        </table></div>)}
    </div>
  </section>
}
