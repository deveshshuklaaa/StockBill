import { useEffect, useMemo, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchCustomerRfm, fetchCustomersAtRisk } from '../../api/analytics'
import SegmentCards from '../../components/analytics/customers/SegmentCards'
import RfmTable from '../../components/analytics/customers/RfmTable'
import AtRiskList from '../../components/analytics/customers/AtRiskList'
import HowSegmentsWork from '../../components/analytics/customers/HowSegmentsWork'
import { DROP_OPTIONS, RECENT_WEEK_OPTIONS, WINDOW_OPTIONS } from '../../components/analytics/customers/helpers'
import { segmentLabel } from '../../components/analytics/SegmentBadge'
import StatusMessage from '../../components/StatusMessage'
import { FilterSelect, ReportEmpty, ReportSummary } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import '../../styles/pages/analytics.css'
import '../../styles/pages/analytics-ledger.css'
import '../../styles/pages/analytics-customers.css'

// Fetch helper: keeps the loading/error/stale-response handling in one place.
function useFetch(fetcher, params) {
  const [state, setState] = useState({ data: null, error: '', busy: true })
  const key = JSON.stringify(params)
  useEffect(() => {
    let cancelled = false
    setState((s) => ({ ...s, busy: true, error: '' }))
    fetcher(JSON.parse(key))
      .then((data) => { if (!cancelled) setState({ data, error: '', busy: false }) })
      .catch((err) => { if (!cancelled) setState({ data: null, error: apiForbiddenMessage(err, 'view insights'), busy: false }) })
    return () => { cancelled = true }
  }, [fetcher, key])
  return state
}

function NumberSelect({ label, value, onChange, options, suffix }) {
  return <FilterSelect label={label}>
    <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {options.map((o) => <option key={o} value={o}>{o} {suffix}</option>)}
    </select>
  </FilterSelect>
}

function plural(n, one, many) { return `${n} ${n === 1 ? one : many}` }

export default function CustomerSegmentsPage() {
  const [days, setDays] = useState(365)
  const [recentWeeks, setRecentWeeks] = useState(8)
  const [dropPct, setDropPct] = useState(50)
  const [segment, setSegment] = useState(null)

  const rfmParams = useMemo(() => ({ days }), [days])
  const riskParams = useMemo(() => ({ recentWeeks, dropPct }), [recentWeeks, dropPct])
  const rfm = useFetch(fetchCustomerRfm, rfmParams)
  const risk = useFetch(fetchCustomersAtRisk, riskParams)

  const rfmData = rfm.data
  const rows = useMemo(
    () => (rfmData?.rows ?? []).filter((r) => !segment || r.segment === segment),
    [rfmData, segment],
  )
  const riskData = risk.data
  const counts = riskData?.counts

  return <section className="page-section insights-page ledger-page customers-page">
    <PageHeader
      eyebrow="Insights"
      title="Customer segments"
      subtitle={`Who buys recently, often and the most, based on the last ${days} days.`}
    />

    <div className="ledger-filters">
      <NumberSelect label="Look back" value={days} onChange={(v) => { setDays(v); setSegment(null) }} options={WINDOW_OPTIONS} suffix="days" />
    </div>

    <div className="table-frame">
      <StatusMessage>{rfm.error}</StatusMessage>
      <ReportSummary busy={rfm.busy}>
        {rfmData ? plural(rfmData.totals?.customers ?? rfmData.rows.length, 'customer', 'customers') : ''}
      </ReportSummary>

      {rfmData && <>
        {!rfmData.enough_data && <p className="customers-notice" role="status">
          Scores mean more once you have at least 5 customers with purchases.
        </p>}
        <SegmentCards counts={rfmData.segments} active={segment} onSelect={setSegment} />
        {segment && <p className="customers-notice">
          Showing {segmentLabel(segment)} only. <button type="button" className="text-button" onClick={() => setSegment(null)}>Show all</button>
        </p>}
        {rfmData.rows.length === 0
          ? <ReportEmpty>No customers with purchases yet.</ReportEmpty>
          : rows.length === 0
            ? <ReportEmpty>No customers in this segment.</ReportEmpty>
            : <RfmTable rows={rows} />}
      </>}
    </div>

    <h2 className="ledger-section-title">Buying less than usual</h2>
    <div className="customers-filter-row">
      <NumberSelect label="Compare the last" value={recentWeeks} onChange={setRecentWeeks} options={RECENT_WEEK_OPTIONS} suffix="weeks" />
      <NumberSelect label="Drop of" value={dropPct} onChange={setDropPct} options={DROP_OPTIONS} suffix="%" />
    </div>
    <div className="table-frame">
      <StatusMessage>{risk.error}</StatusMessage>
      <ReportSummary busy={risk.busy}>
        {riskData?.enough_data
          ? `${plural(counts?.at_risk ?? 0, 'customer', 'customers')} buying less than usual · ${counts?.building_baseline ?? 0} still building a baseline`
          : ''}
      </ReportSummary>
      {riskData && (!riskData.enough_data
        ? <ReportEmpty>Needs about 12 weeks of sales history before it can compare.</ReportEmpty>
        : riskData.rows.length === 0
          ? <ReportEmpty>No one is buying noticeably less than usual.</ReportEmpty>
          : <AtRiskList rows={riskData.rows} />)}
    </div>

    <HowSegmentsWork />
  </section>
}
