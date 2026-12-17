// Quantity strings come as "57.000"; show "57" or "1.25".
export function trimQty(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '0'
  return n.toLocaleString('en-IN', { maximumFractionDigits: 3 })
}

// Reorder points are thresholds, not counts to order: one decimal is enough.
export function roughQty(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '0'
  return n.toLocaleString('en-IN', { maximumFractionDigits: 1 })
}

export function withUnit(value, unit) {
  return unit ? `${trimQty(value)} ${unit}` : trimQty(value)
}

export const isOut = (row) => Number(row.on_hand) <= 0

export const NO_SUPPLIER = '__none__'
