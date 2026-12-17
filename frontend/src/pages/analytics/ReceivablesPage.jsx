import { useEffect, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchReceivablesAging } from '../../api/analytics'
import AgingChart from '../../components/analytics/ledger/AgingChart'
import CustomerAgingTable from '../../components/analytics/ledger/CustomerAgingTable'
import PeriodSelect from '../../components/analytics/ledger/PeriodSelect'
import { formatDate } from '../../components/analytics/ledger/format'
import { money } from '../../components/analytics/SalesTrendChart'
import StatusMessage from '../../components/StatusMessage'
import { MetricCard, ReportEmpty, ReportSummary } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import '../../styles/pages/analytics.css'
import '../../styles/pages/analytics-ledger.css'

export default function ReceivablesPage() {
  const [dsoDays, setDsoDays] = useState(90)
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchReceivablesAging({ dsoDays })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) { setReport(null); setError(apiForbiddenMessage(err, 'view insights')) } })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [dsoDays])

  const dso = report?.dso
  const check = report?.check
  const reconciled = check && Number(check.difference) === 0

  return <section className="page-section insights-page ledger-page">
    <PageHeader eyebrow="Insights" title="Receivables" subtitle="What customers owe, grouped by how old the unpaid amount is." />
    <StatusMessage>{error}</StatusMessage>

    <div className="ledger-filters">
      <PeriodSelect label="DSO period" value={dsoDays} onChange={setDsoDays} />
    </div>

    <div className="table-frame">
      <ReportSummary busy={busy}>{report ? `As of ${formatDate(report.as_of)}` : ''}</ReportSummary>

      {report && <>
        <div className="metric-grid">
          <MetricCard label="Total outstanding" value={money(report.total_outstanding)} />
          <MetricCard label="Overdue" value={money(report.total_overdue)} hint="Based on each customer's current credit terms" />
          <MetricCard label="Advances held" value={money(report.advances)} />
          <MetricCard
            label="DSO"
            value={dso?.value == null ? '—' : `${dso.value} days`}
            hint={dso?.value == null ? 'needs credit sales in the period' : `Average over the last ${dso.days} days of credit sales`}
          />
        </div>

        {report.customers.length === 0
          ? <ReportEmpty>No customers owe money right now.</ReportEmpty>
          : <>
            <AgingChart buckets={report.buckets} />
            <h2 className="ledger-section-title">Customers</h2>
            <CustomerAgingTable customers={report.customers} />
          </>}

        {check && (reconciled
          ? <p className="ledger-check-ok" role="status">Matches customer balances.</p>
          : <p className="ledger-check-warn" role="alert">Does not match customer balances: difference of {money(check.difference)}. Please check before relying on these figures.</p>)}

        <p className="ledger-note">
          Payments that are not tied to a bill are applied to the oldest bills first. Opening balances are shown separately
          because they have no bill date. Overdue uses each customer's current credit days.
        </p>
      </>}
    </div>
  </section>
}
