import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function parts(iso) {
  const [y, m, d] = String(iso).split('-').map(Number)
  return { y, m: MONTHS[(m || 1) - 1], d }
}

// Axis/tooltip label for a bucket start date. Parsed by hand: new Date(iso)
// is UTC and would shift the day in some time zones.
export function formatPeriod(iso, granularity) {
  const { y, m, d } = parts(iso)
  if (granularity === 'month') return `${m} ${y}`
  if (granularity === 'week') return `w/c ${d} ${m}`
  return `${d} ${m}`
}

export function money(value) {
  const n = Number(value || 0)
  const text = Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${n < 0 ? '−' : ''}₹${text}`
}

// Compact rupees for the y-axis: ₹1.2Cr / ₹1.2L / ₹15k / ₹900.
export function compactMoney(value) {
  const n = Number(value || 0)
  const abs = Math.abs(n)
  const trim = (x) => String(Number(x.toFixed(1)))
  const sign = n < 0 ? '−' : ''
  if (abs >= 1e7) return `${sign}₹${trim(abs / 1e7)}Cr`
  if (abs >= 1e5) return `${sign}₹${trim(abs / 1e5)}L`
  if (abs >= 1e3) return `${sign}₹${trim(abs / 1e3)}k`
  return `${sign}₹${trim(abs)}`
}

// Recharts needs concrete colours, so read the design tokens at render time.
function token(name, fallback) {
  if (typeof document === 'undefined') return fallback
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

function TrendTooltip({ active, payload, granularity }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  return <div className="trend-tooltip">
    <strong>{formatPeriod(p.period, granularity)}</strong>
    <dl>
      <dt>Revenue</dt><dd>{money(p.revenue)}</dd>
      <dt>Taxable sales</dt><dd>{money(p.taxable)}</dd>
      <dt>Tax</dt><dd>{money(p.tax)}</dd>
      <dt>Quantity</dt><dd>{Number(p.qty || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</dd>
      <dt>Invoices</dt><dd>{p.invoice_count}</dd>
    </dl>
  </div>
}

export default function SalesTrendChart({ points, granularity }) {
  const data = points.map((p) => ({ ...p, revenue: Number(p.revenue), taxable: Number(p.taxable) }))
  const barColor = token('--color-primary', '#0F5E57')
  const lineColor = token('--color-accent', '#F2B84B')
  const gridColor = token('--color-border', '#DCE3E0')
  const textColor = token('--color-text-muted', '#5E6E6A')
  return <div className="trend-chart" role="img" aria-label="Sales trend chart: revenue as bars and taxable sales as a line">
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={gridColor} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="period" tickFormatter={(v) => formatPeriod(v, granularity)} tick={{ fill: textColor, fontSize: 12 }} minTickGap={16} />
        <YAxis tickFormatter={compactMoney} tick={{ fill: textColor, fontSize: 12 }} width={56} />
        <Tooltip content={<TrendTooltip granularity={granularity} />} />
        <Legend />
        <Bar dataKey="revenue" name="Revenue" fill={barColor} radius={[3, 3, 0, 0]} />
        <Line dataKey="taxable" name="Taxable sales" type="monotone" stroke={lineColor} strokeWidth={2} dot={false} />
      </ComposedChart>
    </ResponsiveContainer>
  </div>
}
