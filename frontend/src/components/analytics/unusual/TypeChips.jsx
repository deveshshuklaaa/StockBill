const CHIPS = [
  { value: '', label: 'All', count: (c) => c.total },
  { value: 'price', label: 'Price', count: (c) => c.price },
  { value: 'quantity', label: 'Quantity', count: (c) => c.quantity },
  { value: 'order_size', label: 'Bill size', count: (c) => c.order_size },
]

export default function TypeChips({ value, onChange, counts }) {
  return <div className="unusual-chips" role="group" aria-label="Type of entry">
    {CHIPS.map((chip) => {
      const active = value === chip.value
      return <button key={chip.value} type="button" className={`unusual-chip${active ? ' active' : ''}`} aria-pressed={active} onClick={() => onChange(chip.value)}>
        {chip.label}{counts ? <span className="unusual-chip-count"> ({Number(chip.count(counts) || 0).toLocaleString('en-IN')})</span> : null}
      </button>
    })}
  </div>
}
