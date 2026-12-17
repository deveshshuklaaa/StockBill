const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// "2026-08-02" -> "2 Aug 2026". Parsed by hand: new Date(iso) is UTC and can shift the day.
export function formatDate(iso, fallback = '—') {
  if (!iso) return fallback
  const [y, m, d] = String(iso).split('-').map(Number)
  if (!y || !m || !d) return fallback
  return `${d} ${MONTHS[m - 1]} ${y}`
}

export function formatQty(value) {
  return Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })
}

export const PERIOD_OPTIONS = [30, 60, 90, 180, 365]
