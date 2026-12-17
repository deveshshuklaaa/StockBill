import { useEffect, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchSalesTrend } from '../../api/analytics'
import AnalyticsFilters from '../../components/analytics/AnalyticsFilters'
import NotEnoughData from '../../components/analytics/NotEnoughData'
import SalesTrendChart, { money } from '../../components/analytics/SalesTrendChart'
import StatusMessage from '../../components/StatusMessage'
import { MetricCard, ReportSummary, daysAgo, today, useReportRange } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import '../../styles/pages/analytics.css'

// Admin-only sales trend. Figures come from the backend; nothing is recomputed here.
export default function InsightsPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [warehouseInput, setWarehouseInput] = useState('')
  const [granularityInput, setGranularityInput] = useState('')
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: daysAgo(89), initialTo: today() })
  // Applied together with the date range when the user presses Apply.
  const [applied, setApplied] = useState({ warehouse: '', granularity: '' })

  function applyAll() {
    setApplied({ warehouse: warehouseInput, granularity: granularityInput })
    apply()
  }

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchSalesTrend({ from: range.from, to: range.to, granularity: applied.granularity, warehouse: applied.warehouse })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) { setReport(null); setError(apiForbiddenMessage(err, 'view insights')) } })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range, applied])

  const totals = report?.totals

  return <section className="page-section insights-page">
    <PageHeader eyebrow="Insights" title="Sales trends" subtitle="Based on posted invoices by invoice date. Credit notes are subtracted in the period of the original invoice, and round-off is left out." />
    <StatusMessage>{error}</StatusMessage>

    <AnalyticsFilters
      from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput}
      warehouse={warehouseInput} onWarehouse={setWarehouseInput}
      granularity={granularityInput} onGranularity={setGranularityInput}
      onApply={applyAll}
    />

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${range.from} → ${range.to}`}</ReportSummary>

      {totals && <div className="metric-grid">
        <MetricCard label="Revenue" value={money(totals.revenue)} />
        <MetricCard label="Taxable sales" value={money(totals.taxable)} />
        <MetricCard label="Tax" value={money(totals.tax)} />
        <MetricCard label="Invoices" value={Number(totals.invoice_count || 0).toLocaleString('en-IN')} />
      </div>}

      {report && (report.enough_data
        ? <SalesTrendChart points={report.points} granularity={report.granularity} />
        : <NotEnoughData />)}
    </div>
  </section>
}
