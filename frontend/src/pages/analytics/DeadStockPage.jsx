import { useEffect, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchDeadStock } from '../../api/analytics'
import DeadStockTable from '../../components/analytics/ledger/DeadStockTable'
import PeriodSelect from '../../components/analytics/ledger/PeriodSelect'
import SellableWarehouseSelect from '../../components/analytics/ledger/SellableWarehouseSelect'
import { money } from '../../components/analytics/SalesTrendChart'
import StatusMessage from '../../components/StatusMessage'
import { MetricCard, ReportEmpty, ReportSummary } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import '../../styles/pages/analytics.css'
import '../../styles/pages/analytics-ledger.css'

export default function DeadStockPage() {
  const [days, setDays] = useState(90)
  const [warehouse, setWarehouse] = useState('')
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchDeadStock({ days, warehouse })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) { setReport(null); setError(apiForbiddenMessage(err, 'view insights')) } })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [days, warehouse])

  const totals = report?.totals

  return <section className="page-section insights-page ledger-page">
    <PageHeader eyebrow="Insights" title="Dead stock" subtitle="Stock that has not sold for a while. Suggestions: consider a discount, a bundle, or a return to the supplier." />
    <StatusMessage>{error}</StatusMessage>

    <div className="ledger-filters">
      <PeriodSelect label="No sale in" value={days} onChange={setDays} />
      <SellableWarehouseSelect value={warehouse} onChange={setWarehouse} />
    </div>

    <div className="table-frame">
      <ReportSummary busy={busy}>{report ? `Products with no sale in the last ${report.days} days` : ''}</ReportSummary>

      {report && <>
        <div className="metric-grid">
          <MetricCard label="Dead items" value={Number(totals.count || 0).toLocaleString('en-IN')} />
          <MetricCard label="Value tied up" value={money(totals.stock_value)} />
          <MetricCard label="Share of inventory" value={totals.share_pct == null ? '—' : `${totals.share_pct}%`} />
        </div>

        {report.rows.length === 0
          ? <ReportEmpty>{`No dead stock — everything in stock has sold in the last ${report.days} days.`}</ReportEmpty>
          : <DeadStockTable rows={report.rows} />}

        {(report.notes || []).map((n) => <p key={n} className="ledger-note">{n}</p>)}
      </>}
    </div>
  </section>
}
