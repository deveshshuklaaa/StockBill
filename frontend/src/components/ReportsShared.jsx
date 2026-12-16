import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { dateRangeErrors } from '../utils/validators'
import { EmptyState, Field, Icon, Spinner } from './ui'

// Shared date-range + report navigation for all report pages.
// Date semantics: backend invoice_date/purchase invoice_date, inclusive
// on both boundaries (from=X&to=X covers the whole day X).
// Dates are built from the browser's local calendar day, not toISOString()
// (UTC): in IST, local midnight is 18:30 the previous day in UTC, so a UTC
// slice would put the 1st of the month on the last day of the month before.
export function localDateString(d) {
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

export function today() { return localDateString(new Date()) }

export function daysAgo(n) {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return localDateString(d)
}

export function startOfMonth() {
  const d = new Date()
  return localDateString(new Date(d.getFullYear(), d.getMonth(), 1))
}

// Indian financial year starts on 1 April: Jan-Mar belong to the FY that
// began in April of the previous calendar year.
export function startOfFinancialYear(now = new Date()) {
  const year = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1
  return localDateString(new Date(year, 3, 1))
}

// Date-range problems, keyed by field. From must be on or before To and
// neither may be in the future (reports only cover days that have happened).
// From / To date inputs with validation on blur. `showErrors` forces the
// messages visible (set after a failed Apply).
export function DateRangeFields({ from, to, onFrom, onTo, fromLabel = 'From', toLabel = 'To', showErrors = false }) {
  const [touched, setTouched] = useState({ from: false, to: false })
  const errors = dateRangeErrors(from, to)
  const visible = (key) => ((touched[key] || showErrors) ? errors[key] : undefined)
  const markTouched = (key) => setTouched((current) => ({ ...current, [key]: true }))
  return <>
    <Field label={fromLabel} required error={visible('from')} className="report-field">
      <input type="date" value={from} max={to && to < today() ? to : today()} onChange={(e) => onFrom(e.target.value)} onBlur={() => markTouched('from')} />
    </Field>
    <Field label={toLabel} required error={visible('to')} className="report-field">
      <input type="date" value={to} min={from || undefined} max={today()} onChange={(e) => onTo(e.target.value)} onBlur={() => markTouched('to')} />
    </Field>
  </>
}

// Filter bar shared by every report: date range, report-specific selects
// (children), and an Apply button that refuses an invalid range.
export default function ReportFilters({ from, to, onFrom, onTo, onApply, fromLabel = 'From', toLabel = 'To', children }) {
  const [showErrors, setShowErrors] = useState(false)

  function submit(event) {
    event.preventDefault()
    if (Object.keys(dateRangeErrors(from, to)).length > 0) { setShowErrors(true); return }
    setShowErrors(false)
    onApply()
  }

  return <form className="report-filters" onSubmit={submit} noValidate aria-label="Report filters">
    <DateRangeFields from={from} to={to} onFrom={onFrom} onTo={onTo} fromLabel={fromLabel} toLabel={toLabel} showErrors={showErrors} />
    {children}
    <div className="report-actions">
      <button type="submit" className="btn btn-primary"><Icon name="filter" size={16} /> Apply</button>
    </div>
  </form>
}

// Label + control wrapper for a report-specific filter (select or input).
export function FilterSelect({ label, children }) {
  return <Field label={label} className="report-field">{children}</Field>
}

export function useReportRange({ initialFrom, initialTo } = {}) {
  const [fromInput, setFromInput] = useState(initialFrom)
  const [toInput, setToInput] = useState(initialTo)
  const [range, setRange] = useState({ from: initialFrom, to: initialTo })
  const [loading, setLoading] = useState(false)

  useEffect(() => { setLoading(false) }, [range])

  function apply() {
    if (!fromInput || !toInput) return
    setRange({ from: fromInput, to: toInput })
  }

  return { fromInput, toInput, setFromInput, setToInput, range, apply, loading }
}

// tone="danger" is the red "cancelled" card.
export function MetricCard({ label, value, hint, to, onClick, tone }) {
  const body = <><div className="metric-label">{label}</div><div className="metric-value">{value}</div>{hint && <div className="metric-hint">{hint}</div>}</>
  const toneClass = tone === 'danger' ? ' cancelled-metric' : ''
  if (to) return <Link className={`metric-card linked${toneClass}`} to={to} onClick={onClick}>{body}</Link>
  return <div className={`metric-card${toneClass}`}>{body}</div>
}

// Header + count line above a report's results. While the report is being
// generated the count line is replaced by the spinner.
export function ReportSummary({ busy, children }) {
  return <div className="table-meta report-table-meta">
    {busy ? <Spinner size={14} label="Calculating..." /> : <span>{children}</span>}
  </div>
}

export function ReportEmpty({ children }) {
  return <EmptyState icon="chart" title={children} />
}

export function ReportTable({ columns, rows, renderRow, emptyMessage }) {
  if (!rows.length) return <ReportEmpty>{emptyMessage}</ReportEmpty>
  return <div className="table-scroll"><table>
    <thead><tr>{columns.map((c) => <th key={c.key} className={c.alignRight ? 'num' : undefined}>{c.label}</th>)}</tr></thead>
    <tbody>{rows.map((row) => renderRow(row))}</tbody>
  </table></div>
}
