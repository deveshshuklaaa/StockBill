import { FilterSelect } from '../../ReportsShared'
import { PERIOD_OPTIONS } from './format'

export default function PeriodSelect({ label, value, onChange }) {
  return <FilterSelect label={label}>
    <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {PERIOD_OPTIONS.map((d) => <option key={d} value={d}>{d} days</option>)}
    </select>
  </FilterSelect>
}
