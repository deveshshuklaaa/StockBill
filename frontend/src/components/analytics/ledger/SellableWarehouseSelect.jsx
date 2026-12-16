import { useEffect, useState } from 'react'
import { fetchWarehouses } from '../../../api/warehouses'
import { FilterSelect } from '../../ReportsShared'

// Own select because WarehouseSelect's empty label ("All warehouses") is fixed.
export default function SellableWarehouseSelect({ value, onChange }) {
  const [warehouses, setWarehouses] = useState([])
  useEffect(() => {
    let cancelled = false
    fetchWarehouses().then((rows) => { if (!cancelled) setWarehouses(rows) }).catch(() => {})
    return () => { cancelled = true }
  }, [])
  return <FilterSelect label="Warehouse">
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All sellable warehouses</option>
      {warehouses.map((w) => <option key={w.id} value={String(w.id)}>{w.name}</option>)}
    </select>
  </FilterSelect>
}
