import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { fetchStockMovementReport } from '../../api/reports'
import { fetchWarehouses } from '../../api/warehouses'
import StatusMessage from '../../components/StatusMessage'
import { FilterSelect, MetricCard, ReportSummary, today } from '../../components/ReportsShared'
import { Field, PageHeader } from '../../components/ui'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { formatQuantity } from '../../utils/format'
import { dateNotFuture } from '../../utils/validators'

const MOVEMENT_LABELS = {
  OPENING_STOCK: 'Opening Stock',
  PURCHASE: 'Purchase',
  PURCHASE_REVERSAL: 'Purchase Reversal',
  SALE: 'Sale',
  SALE_REVERSAL: 'Sale Reversal',
  SALES_RETURN: 'Sales Return',
  PURCHASE_RETURN: 'Purchase Return',
  DAMAGE: 'Damage',
  ADJUSTMENT: 'Adjustment',
  STOCK_ADJUSTMENT_IN: 'Stock Adjustment In',
  STOCK_ADJUSTMENT_OUT: 'Stock Adjustment Out',
  TRANSFER_IN: 'Transfer In',
  TRANSFER_OUT: 'Transfer Out',
}

// Both dates are optional here; when given they must not be in the future
// and From must not be after To.
function dateErrors(from, to) {
  const errors = {}
  const fromError = dateNotFuture(from)
  const toError = dateNotFuture(to)
  if (fromError) errors.from = fromError
  if (toError) errors.to = toError
  if (!errors.from && !errors.to && from && to && from > to) errors.to = 'End date must be on or after the start date'
  return errors
}

// Read-only aggregate over the append-only StockLedger; totals computed
// server-side across the whole filtered set.
export default function StockMovementReportPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [warehouses, setWarehouses] = useState([])
  const [warehouse, setWarehouse] = useState('')
  const [movementType, setMovementType] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [referenceInput, setReferenceInput] = useState('')
  const reference = useDebouncedValue(referenceInput, 300)
  const [touched, setTouched] = useState({ from: false, to: false })

  const errors = dateErrors(from, to)
  const invalid = Object.keys(errors).length > 0
  const shown = (key) => (touched[key] ? errors[key] : undefined)
  const touch = (key) => setTouched((current) => ({ ...current, [key]: true }))

  useEffect(() => {
    fetchWarehouses().then(setWarehouses).catch(() => {})
  }, [])

  useEffect(() => {
    if (invalid) return undefined
    let cancelled = false
    setBusy(true); setError('')
    fetchStockMovementReport({ warehouse, movementType, from, to, reference })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [warehouse, movementType, from, to, reference, invalid])

  return <section className="page-section">
    <PageHeader eyebrow="Reports / inventory" title="Stock Movement" subtitle="Aggregate view over the append-only stock ledger. Line-level history lives in the Stock Ledger screen." />
    <StatusMessage>{error}</StatusMessage>

    <div className="report-filters" role="search" aria-label="Report filters">
      <FilterSelect label="Warehouse"><select value={warehouse} onChange={(e) => setWarehouse(e.target.value)} aria-label="Filter by warehouse"><option value="">All</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></FilterSelect>
      <FilterSelect label="Movement"><select value={movementType} onChange={(e) => setMovementType(e.target.value)} aria-label="Filter by movement type"><option value="">All</option>{Object.entries(MOVEMENT_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></FilterSelect>
      <Field label="From" error={shown('from')} className="report-field"><input type="date" value={from} max={to || today()} onChange={(e) => setFrom(e.target.value)} onBlur={() => touch('from')} aria-label="From date" /></Field>
      <Field label="To" error={shown('to')} className="report-field"><input type="date" value={to} min={from || undefined} max={today()} onChange={(e) => setTo(e.target.value)} onBlur={() => touch('to')} aria-label="To date" /></Field>
      <FilterSelect label="Reference"><input value={referenceInput} onChange={(e) => setReferenceInput(e.target.value)} placeholder="e.g. PI/26-27/" aria-label="Filter by reference" /></FilterSelect>
    </div>

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${report ? report.movement_count : 0} movements`}</ReportSummary>

      {report && <div className="metric-grid">
        <MetricCard label="Movements" value={report.movement_count} />
        <MetricCard label="Inflow" value={`+${formatQuantity(report.inflow, 'piece')}`} />
        <MetricCard label="Outflow" value={formatQuantity(report.outflow, 'piece')} />
        <MetricCard label="Net quantity" value={formatQuantity(report.net_quantity, 'piece')} />
      </div>}

      {report && report.by_movement_type.length > 0 && <div className="table-scroll"><table>
        <thead><tr><th>Movement type</th><th className="num">Count</th><th className="num">Net quantity</th></tr></thead>
        <tbody>{report.by_movement_type.map((row) => <tr key={row.movement_type}>
          <td><span className="type-chip">{MOVEMENT_LABELS[row.movement_type] || row.movement_type}</span></td>
          <td className="num">{row.movement_count}</td>
          <td className="num"><strong>{formatQuantity(row.net_quantity, 'piece')}</strong></td>
        </tr>)}</tbody>
      </table></div>}
    </div>
  </section>
}
