import { useEffect, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchMargins } from '../../api/analytics'
import ReportFilters, { FilterSelect } from '../../components/ReportsShared'
import WarehouseSelect from '../../components/analytics/WarehouseSelect'
import { money } from '../../components/analytics/SalesTrendChart'
import MarginsChart from '../../components/analytics/margins/MarginsChart'
import MarginsTable from '../../components/analytics/margins/MarginsTable'
import TopBottomList from '../../components/analytics/margins/TopBottomList'
import { pct } from '../../components/analytics/margins/chartUtils'
import StatusMessage from '../../components/StatusMessage'
import { MetricCard, ReportEmpty, ReportSummary, daysAgo, today, useReportRange } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import '../../styles/pages/analytics.css'
import '../../styles/pages/analytics-sales.css'

const BY = [['product', 'Product'], ['customer', 'Customer'], ['category', 'Category']]
const SORT = [['margin', 'Margin ₹'], ['margin_pct', 'Margin %'], ['revenue', 'Revenue']]

export default function MarginsPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [warehouseInput, setWarehouseInput] = useState('')
  const [byInput, setByInput] = useState('product')
  const [sortInput, setSortInput] = useState('margin')
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: daysAgo(29), initialTo: today() })
  const [applied, setApplied] = useState({ warehouse: '', by: 'product', sort: 'margin' })

  function applyAll() {
    setApplied({ warehouse: warehouseInput, by: byInput, sort: sortInput })
    apply()
  }

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchMargins({ from: range.from, to: range.to, warehouse: applied.warehouse, by: applied.by, sort: applied.sort })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) { setReport(null); setError(apiForbiddenMessage(err, 'view insights')) } })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range, applied])

  const totals = report?.totals
  const rows = report?.rows || []
  const byLabel = BY.find(([v]) => v === (report?.by || applied.by))?.[1] || 'Product'

  return <section className="page-section insights-page margins-page">
    <PageHeader eyebrow="Insights" title="Margins" subtitle="Revenue excludes GST and credit notes are subtracted. Margin % is profit as a share of sales; markup % is profit as a share of cost, which matches the percentage on the Profit report." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={applyAll}>
      <WarehouseSelect value={warehouseInput} onChange={setWarehouseInput} />
      <FilterSelect label="View by">
        <select value={byInput} onChange={(e) => setByInput(e.target.value)}>
          {BY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </FilterSelect>
      <FilterSelect label="Sort by">
        <select value={sortInput} onChange={(e) => setSortInput(e.target.value)}>
          {SORT.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </FilterSelect>
    </ReportFilters>

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${range.from} → ${range.to}`}</ReportSummary>

      {totals && <div className="metric-grid">
        <MetricCard label="Revenue (ex-GST)" value={money(totals.revenue)} />
        <MetricCard label="Cost of goods" value={money(totals.cogs)} />
        <MetricCard label="Gross margin ₹" value={money(totals.margin)} tone={Number(totals.margin) < 0 ? 'danger' : undefined} />
        <MetricCard label="Margin %" value={pct(totals.margin_pct)} hint={`Markup ${pct(totals.markup_pct)}`} />
      </div>}

      {report && (rows.length === 0
        ? <ReportEmpty>No sales in this period.</ReportEmpty>
        : <>
          <MarginsChart rows={rows} label={byLabel.toLowerCase() + 's'} />
          <TopBottomList rows={[...rows]} />
          <MarginsTable rows={rows} nameLabel={byLabel} />
        </>)}
    </div>
  </section>
}
