import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { fetchProductSalesReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import ReportFilters, { MetricCard, ReportEmpty, ReportSummary, useReportRange, startOfMonth, today } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import { formatQuantityWithUnit } from '../../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// POSTED lines only; COGS is the historical snapshot — current cost/WAC
// never restates old sales.
export default function ProductSalesReportPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: startOfMonth(), initialTo: today() })

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchProductSalesReport({ from: range.from, to: range.to })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range])

  return <section className="page-section">
    <PageHeader eyebrow="Reports / sales" title="Product Sales" subtitle="Per-product sales with historical COGS — cost is the snapshot taken at sale time, never today's WAC." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={apply} />

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${report ? report.products.length : 0} product${report?.products?.length === 1 ? '' : 's'} · ${range.from} → ${range.to}`}</ReportSummary>

      {report && <div className="metric-grid">
        <MetricCard label="Total sales value" value={money(report.total_revenue)} />
        <MetricCard label="Total COGS" value={money(report.total_cogs)} />
        <MetricCard label="Total gross profit" value={money(report.total_gross_profit)} />
      </div>}

      {report && (report.products.length === 0
        ? <ReportEmpty>No posted sales in this period.</ReportEmpty>
        : <div className="table-scroll"><table>
          <thead><tr><th>Product</th><th className="num">Qty sold</th><th className="num">Discounts</th><th className="num">Taxable</th><th className="num">GST</th><th className="num">Sales value</th><th className="num">COGS</th><th className="num">Gross profit</th><th className="num">Margin</th></tr></thead>
          <tbody>{report.products.map((row) => <tr key={row.product_id}>
            <td>
              <strong>{row.product_name}</strong>
              {row.variant_snapshot && row.variant_snapshot !== row.product_name && (
                <small>Sold as: {row.variant_snapshot}</small>
              )}
            </td>
            <td className="num">{formatQuantityWithUnit(row.quantity_sold, row.base_unit)}</td>
            <td className="num">{money(row.discounts)}</td>
            <td className="num">{money(row.taxable_sales)}</td>
            <td className="num">{money(row.gst)}</td>
            <td className="num">{money(row.sales_value)}</td>
            <td className="num">{money(row.cogs)}</td>
            <td className="num"><strong>{money(row.gross_profit)}</strong></td>
            <td className="num">{row.margin_percent != null ? `${row.margin_percent}%` : '—'}</td>
          </tr>)}</tbody>
        </table></div>)}
    </div>
  </section>
}
