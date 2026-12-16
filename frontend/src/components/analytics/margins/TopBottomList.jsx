import { isNegative, pct } from './chartUtils'

function List({ title, rows }) {
  return <section aria-label={title}>
    <h3>{title}</h3>
    <ol>{rows.map((r) => <li key={`${r.key.id ?? 'none'}-${r.key.name}`}>
      <span title={r.key.name}>{r.key.name}</span>
      <span className={isNegative(r.margin_pct) ? 'neg' : undefined}>{pct(r.margin_pct)}</span>
    </li>)}</ol>
  </section>
}

// Highest and lowest margin % among rows that actually have revenue.
export default function TopBottomList({ rows }) {
  const ranked = rows.filter((r) => Number(r.revenue) > 0 && r.margin_pct !== null && r.margin_pct !== undefined)
    .sort((a, b) => Number(b.margin_pct) - Number(a.margin_pct))
  if (ranked.length < 2) return null
  // Never let the two lists share rows: each shows at most half of the ranked rows.
  const n = Math.min(5, Math.floor(ranked.length / 2))
  return <div className="quick-view">
    <List title={`Top ${n} by margin %`} rows={ranked.slice(0, n)} />
    <List title={`Bottom ${n} by margin %`} rows={ranked.slice(-n).reverse()} />
  </div>
}
