import { useEffect, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchAnomalies } from '../../api/analytics'
import FlagCard from '../../components/analytics/unusual/FlagCard'
import HowItWorks from '../../components/analytics/unusual/HowItWorks'
import TypeChips from '../../components/analytics/unusual/TypeChips'
import NotEnoughData from '../../components/analytics/NotEnoughData'
import StatusMessage from '../../components/StatusMessage'
import ReportFilters, { FilterSelect, MetricCard, ReportEmpty, ReportSummary, daysAgo, today, useReportRange } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import '../../styles/pages/analytics.css'
import '../../styles/pages/analytics-unusual.css'

const SENSITIVITY = [
  { value: 1.5, label: 'More flags' },
  { value: 3, label: 'Balanced' },
  { value: 5, label: 'Fewer flags' },
]
const fmt = (n) => Number(n || 0).toLocaleString('en-IN')

export default function UnusualEntriesPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sensitivity, setSensitivity] = useState(3)
  const [type, setType] = useState('')
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: daysAgo(29), initialTo: today() })

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchAnomalies({ from: range.from, to: range.to, sensitivity, type })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) { setReport(null); setError(apiForbiddenMessage(err, 'view insights')) } })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range, sensitivity, type])

  const flags = report?.flags || []
  const counts = report?.counts
  // counts always cover all types; the cap applies after the type filter
  const found = counts ? (report?.type ? counts[report.type] : counts.total) : 0

  return <section className="page-section insights-page unusual-page">
    <PageHeader eyebrow="Insights" title="Unusual entries" subtitle="Bills and lines that look different from usual, found by smart rules. Worth a second look; not necessarily wrong." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={apply}>
      <FilterSelect label="Sensitivity">
        <select value={sensitivity} onChange={(e) => setSensitivity(Number(e.target.value))}>
          {SENSITIVITY.map((o) => <option key={o.value} value={o.value}>{`${o.label} (${o.value})`}</option>)}
        </select>
      </FilterSelect>
    </ReportFilters>

    <TypeChips value={type} onChange={setType} counts={counts} />

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${range.from} → ${range.to}`}</ReportSummary>

      {report && <>
        <div className="metric-grid">
          <MetricCard label="Flags found" value={fmt(counts?.total)} />
          <MetricCard label="Lines checked" value={fmt(report.checked?.lines)} />
          <MetricCard label="Bills checked" value={fmt(report.checked?.invoices)} />
        </div>

        {!report.enough_data
          ? <ReportEmpty>Not enough history yet. Each product or customer needs at least 5 past bills to compare against.</ReportEmpty>
          : flags.length === 0
            ? <ReportEmpty>Nothing unusual in this period.</ReportEmpty>
            : <>
              {found > flags.length && <p className="unusual-note">{`Showing the ${fmt(flags.length)} strongest of ${fmt(found)} flags.`}</p>}
              <ul className="unusual-list">{flags.map((f) => <FlagCard key={`${f.type}-${f.line_id ?? 'inv'}-${f.invoice.id}`} flag={f} />)}</ul>
            </>}
      </>}
    </div>

    <HowItWorks />
  </section>
}
