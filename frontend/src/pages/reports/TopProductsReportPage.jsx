import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { fetchTopProductsReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import ReportFilters, { FilterSelect, ReportEmpty, ReportSummary, useReportRange, startOfMonth, today } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import { formatQuantity } from '../../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// POSTED-lines ranking; current inventory is never a sales proxy.
export default function TopProductsReportPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sortBy, setSortBy] = useState('quantity')
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: startOfMonth(), initialTo: today() })
  const [sortFilter, setSortFilter] = useState('quantity')

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchTopProductsReport({ from: range.from, to: range.to, sortBy: sortFilter })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range, sortFilter])

  function applyAll() {
    apply()
    setSortFilter(sortBy)
  }

  return <section className="page-section">
    <PageHeader eyebrow="Reports / sales" title="Top Products" subtitle="Ranking of posted sales by quantity, revenue, or gross profit for the period." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={applyAll}>
      <FilterSelect label="Rank by"><select value={sortBy} onChange={(e) => setSortBy(e.target.value)} aria-label="Rank products by"><option value="quantity">Quantity sold</option><option value="revenue">Sales value</option><option value="profit">Gross profit</option></select></FilterSelect>
    </ReportFilters>

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${report ? report.products.length : 0} ranked product${report?.products?.length === 1 ? '' : 's'} · ${range.from} → ${range.to}`}</ReportSummary>

      {report && (report.products.length === 0
        ? <ReportEmpty>No posted sales in this period.</ReportEmpty>
        : <div className="table-scroll"><table>
          <thead><tr><th>Rank</th><th>Product</th><th className="num">Quantity</th><th className="num">Revenue</th><th className="num">COGS</th><th className="num">Gross profit</th></tr></thead>
          <tbody>{report.products.map((row) => <tr key={row.product_id}>
            <td><strong>#{row.rank}</strong></td>
            <td>
              <strong>{row.product_name}</strong>
              {row.variant_snapshot && row.variant_snapshot !== row.product_name && (
                <small>Sold as: {row.variant_snapshot}</small>
              )}
            </td>
            <td className="num">{formatQuantity(row.total_quantity, 'piece')}</td>
            <td className="num">{money(row.total_revenue)}</td>
            <td className="num">{money(row.total_cogs)}</td>
            <td className="num"><strong>{money(row.total_profit)}</strong></td>
          </tr>)}</tbody>
        </table></div>)}
    </div>
  </section>
}
