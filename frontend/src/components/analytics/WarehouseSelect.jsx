import { useEffect, useState } from 'react'
import { fetchWarehouses } from '../../api/warehouses'
import { FilterSelect } from '../ReportsShared'

// Warehouse picker for analytics filters. Empty value = all warehouses.
export default function WarehouseSelect({ value, onChange, label = 'Warehouse' }) {
  const [warehouses, setWarehouses] = useState([])
  useEffect(() => {
    let cancelled = false
    fetchWarehouses().then((rows) => { if (!cancelled) setWarehouses(rows) }).catch(() => {})
    return () => { cancelled = true }
  }, [])
  return <FilterSelect label={label}>
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All warehouses</option>
      {warehouses.map((w) => <option key={w.id} value={String(w.id)}>{w.name}</option>)}
    </select>
  </FilterSelect>
}
