import { useEffect, useMemo, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchReorder } from '../../api/analytics'
import HowWorkedOut from '../../components/analytics/reorder/HowWorkedOut'
import ReorderCards from '../../components/analytics/reorder/ReorderCards'
import ReorderTable from '../../components/analytics/reorder/ReorderTable'
import { NO_SUPPLIER } from '../../components/analytics/reorder/format'
import PeriodSelect from '../../components/analytics/ledger/PeriodSelect'
import SellableWarehouseSelect from '../../components/analytics/ledger/SellableWarehouseSelect'
import StatusMessage from '../../components/StatusMessage'
import { FilterSelect, MetricCard, ReportEmpty, ReportSummary } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'
import '../../styles/pages/analytics.css'
import '../../styles/pages/analytics-ledger.css'
import '../../styles/pages/analytics-reorder.css'

const COVER_OPTIONS = [15, 30, 45, 60]
const SAFETY_OPTIONS = [0, 3, 7, 14]

function NumberSelect({ label, value, onChange, options }) {
  return <FilterSelect label={label}>
    <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {options.map((d) => <option key={d} value={d}>{d} days</option>)}
    </select>
  </FilterSelect>
}

function supplierListed(rows, supplier) {
  if (!supplier) return true
  if (supplier === NO_SUPPLIER) return rows.some((r) => !r.supplier)
  return rows.some((r) => r.supplier && String(r.supplier.id) === supplier)
}

export default function ReorderPage() {
  const [days, setDays] = useState(90)
  const [coverDays, setCoverDays] = useState(30)
  const [safetyDays, setSafetyDays] = useState(7)
  const [warehouse, setWarehouse] = useState('')
  const [supplier, setSupplier] = useState('')
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchReorder({ days, safetyDays, coverDays, warehouse })
      .then((data) => {
        if (cancelled) return
        setReport(data)
        // Drop a supplier choice the new data no longer lists, so it can't silently return on a later refetch.
        setSupplier((current) => (supplierListed(data?.rows || [], current) ? current : ''))
      })
      .catch((err) => { if (!cancelled) { setReport(null); setError(apiForbiddenMessage(err, 'view reorder suggestions')) } })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [days, coverDays, safetyDays, warehouse])

  const allRows = useMemo(() => report?.rows || [], [report])
  const suppliers = useMemo(() => {
    const seen = new Map()
    allRows.forEach((r) => { if (r.supplier) seen.set(String(r.supplier.id), r.supplier.name) })
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [allRows])
  const hasNoSupplier = allRows.some((r) => !r.supplier)
  // A supplier picked earlier may vanish after a refetch; fall back to "All suppliers".
  const activeSupplier = supplier && (supplier === NO_SUPPLIER ? hasNoSupplier : suppliers.some(([id]) => id === supplier)) ? supplier : ''
  const rows = useMemo(() => {
    if (!activeSupplier) return allRows
    if (activeSupplier === NO_SUPPLIER) return allRows.filter((r) => !r.supplier)
    return allRows.filter((r) => String(r.supplier?.id) === activeSupplier)
  }, [allRows, activeSupplier])

  const counts = report?.counts

  return <section className="page-section insights-page ledger-page">
    <PageHeader eyebrow="Insights" title="Reorder suggestions" subtitle="Products running low, based on recent sales and how often you restock. Smart rules, not a forecast." />
    <StatusMessage>{error}</StatusMessage>

    <div className="ledger-filters">
      <PeriodSelect label="Sales window" value={days} onChange={setDays} />
      <NumberSelect label="Cover after arrival" value={coverDays} onChange={setCoverDays} options={COVER_OPTIONS} />
      <NumberSelect label="Safety" value={safetyDays} onChange={setSafetyDays} options={SAFETY_OPTIONS} />
      <SellableWarehouseSelect value={warehouse} onChange={setWarehouse} />
      <FilterSelect label="Supplier">
        <select value={activeSupplier} onChange={(e) => setSupplier(e.target.value)}>
          <option value="">All suppliers</option>
          {suppliers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          {hasNoSupplier && <option value={NO_SUPPLIER}>No supplier</option>}
        </select>
      </FilterSelect>
    </div>

    <div className="table-frame">
      <ReportSummary busy={busy}>{report ? `Based on sales in the last ${report.params?.days ?? days} days` : ''}</ReportSummary>

      {report && <>
        <div className="metric-grid">
          <MetricCard label="Listed" value={Number(counts?.listed || 0).toLocaleString('en-IN')} />
          <MetricCard label="Out of stock" value={Number(counts?.out_of_stock || 0).toLocaleString('en-IN')} tone={counts?.out_of_stock ? 'danger' : undefined} />
          <MetricCard label="Lead time from purchase history" value={Number(counts?.estimated_lead_time || 0).toLocaleString('en-IN')} />
        </div>

        {report.enough_data === false && <ReportEmpty>Not enough sales history yet. Suggestions improve once products have sold on at least 3 different days.</ReportEmpty>}

        {rows.length === 0
          ? <ReportEmpty>Nothing needs reordering right now.</ReportEmpty>
          : <>
            <ReorderTable rows={rows} />
            <ReorderCards rows={rows} />
          </>}

        <HowWorkedOut formula={report.formula} />
      </>}
    </div>
  </section>
}
