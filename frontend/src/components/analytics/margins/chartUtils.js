// Recharts needs concrete colours, so read the design tokens at render time.
export function token(name, fallback) {
  if (typeof document === 'undefined') return fallback
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

export function pct(value) {
  return value === null || value === undefined || value === '' ? '—' : `${value}%`
}

export function qtyText(value) {
  return Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })
}

export function isNegative(value) {
  return Number(value) < 0
}

export function truncate(text, max = 18) {
  const s = String(text ?? '')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}
