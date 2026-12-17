import ReportFilters, { FilterSelect } from '../ReportsShared'
import WarehouseSelect from './WarehouseSelect'

export const GRANULARITY_OPTIONS = [
  { value: '', label: 'Auto' },
  { value: 'day', label: 'Daily' },
  { value: 'week', label: 'Weekly' },
  { value: 'month', label: 'Monthly' },
]

// Date range + warehouse + granularity. "Auto" is the empty value, which the
// API layer omits so the server picks a sensible bucket size.
export default function AnalyticsFilters({ from, to, onFrom, onTo, warehouse, onWarehouse, granularity, onGranularity, onApply }) {
  return <ReportFilters from={from} to={to} onFrom={onFrom} onTo={onTo} onApply={onApply}>
    <WarehouseSelect value={warehouse} onChange={onWarehouse} />
    <FilterSelect label="Group by">
      <select value={granularity} onChange={(e) => onGranularity(e.target.value)}>
        {GRANULARITY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </FilterSelect>
  </ReportFilters>
}
