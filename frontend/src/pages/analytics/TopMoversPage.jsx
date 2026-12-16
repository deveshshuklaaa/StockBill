import { useEffect, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchTopMovers } from '../../api/analytics'
import ReportFilters, { FilterSelect } from '../../components/ReportsShared'
import WarehouseSelect from '../../components/analytics/WarehouseSelect'
import { ReportEmpty } from '../../components/ReportsShared'
import { money } from '../../components/analytics/SalesTrendChart'
import ParetoChart from '../../components/analytics/margins/ParetoChart'
import { pct, qtyText } from '../../components/analytics/margins/chartUtils'
import StatusMessage from '../../components/StatusMessage'
import { MetricCard, ReportSummary, daysAgo, today, useReportRange } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import '../../styles/pages/analytics.css'
import '../../styles/pages/analytics-sales.css'

const METRICS = [['revenue', 'Revenue'], ['qty', 'Quantity'], ['margin', 'Margin']]
const LIMITS = [10, 20, 50]

export default function TopMoversPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [warehouseInput, setWarehouseInput] = useState('')
  const [metricInput, setMetricInput] = useState('revenue')
  const [limitInput, setLimitInput] = useState('20')
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: daysAgo(29), initialTo: today() })
  const [applied, setApplied] = useState({ warehouse: '', metric: 'revenue', limit: '20' })

  function applyAll() {
    setApplied({ warehouse: warehouseInput, metric: metricInput, limit: limitInput })
    apply()
  }

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchTopMovers({ from: range.from, to: range.to, warehouse: applied.warehouse, metric: applied.metric, limit: Number(applied.limit) })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) { setReport(null); setError(apiForbiddenMessage(err, 'view insights')) } })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range, applied])

  const metric = report?.metric || applied.metric
  const word = { revenue: 'revenue', qty: 'quantity sold', margin: 'margin' }[metric] || metric
  const rows = report?.rows || []
  const isQty = metric === 'qty'
  const valueText = (v) => (isQty ? qtyText(v) : money(v))

  return <section className="page-section insights-page movers-page">
    <PageHeader eyebrow="Insights" title="Top movers" subtitle="Products ranked by what they contribute. Based on posted invoices, revenue excludes GST and credit notes are subtracted." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={applyAll}>
      <WarehouseSelect value={warehouseInput} onChange={setWarehouseInput} />
      <FilterSelect label="Rank by">
        <select value={metricInput} onChange={(e) => setMetricInput(e.target.value)}>
          {METRICS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </FilterSelect>
      <FilterSelect label="Show top">
        <select value={limitInput} onChange={(e) => setLimitInput(e.target.value)}>
          {LIMITS.map((n) => <option key={n} value={String(n)}>{n}</option>)}
        </select>
      </FilterSelect>
    </ReportFilters>

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${range.from} → ${range.to}`}</ReportSummary>

      {report && (!report.enough_data
        ? <ReportEmpty>Not enough data yet — rankings appear once at least three products have sales in this period.</ReportEmpty>
        : <>
          <MetricCard label={`Total ${word}`} value={valueText(report.total)} />
          <p className="pareto-headline">{`${report.pareto.items_for_80pct} of ${report.pareto.total_items} products make up 80% of ${word}`}</p>
          {isQty && <p className="pareto-note">Quantities add up different units across products (for example kg and pieces), so read them as a rough ranking only.</p>}
          <ParetoChart rows={rows} metric={metric} />
          <div className="table-scroll"><table className="margin-table">
            <thead><tr>
              <th className="num">Rank</th><th>Product</th><th className="num">{isQty ? 'Quantity' : 'Value'}</th>
              <th className="num">Share %</th><th className="num">Cumulative %</th>
              <th className="num">Revenue</th><th className="num">Qty</th><th className="num">Margin</th>
            </tr></thead>
            <tbody>{rows.map((r) => <tr key={r.product.id}>
              <td className="num">{r.rank}</td>
              <td className="name" title={r.product.name}>{r.product.name}</td>
              <td className="num">{valueText(r.value)}</td>
              <td className="num">{pct(r.share_pct)}</td>
              <td className="num">{pct(r.cumulative_pct)}</td>
              <td className="num">{money(r.revenue)}</td>
              <td className="num">{qtyText(r.qty)}</td>
              <td className={`num${Number(r.margin) < 0 ? ' neg' : ''}`}>{money(r.margin)}</td>
            </tr>)}</tbody>
          </table></div>
        </>)}
    </div>
  </section>
}
