import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { compactMoney, money } from '../SalesTrendChart'

// Short axis labels so five buckets fit at 375px; the tooltip shows the long form.
const LABELS = { opening: 'Opening', '0-30': '0–30', '31-60': '31–60', '61-90': '61–90', '90+': '90+' }
const LONG_LABELS = { opening: 'Opening balance', '0-30': '0–30 days', '31-60': '31–60 days', '61-90': '61–90 days', '90+': 'Over 90 days' }
const COLOR_VARS = {
  opening: ['--color-text-muted', '#5E6E6A'],
  '0-30': ['--color-primary', '#0F5E57'],
  '31-60': ['--color-accent', '#F2B84B'],
  '61-90': ['--status-warning-text', '#9A5B0B'],
  '90+': ['--color-danger', '#B42318'],
}

function token(name, fallback) {
  if (typeof document === 'undefined') return fallback
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

function AgingTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  return <div className="trend-tooltip"><strong>{LONG_LABELS[p.key] || p.label}</strong><div>{money(p.amount)}</div></div>
}

// Older buckets get warmer colours: primary -> accent -> warning -> danger.
export default function AgingChart({ buckets }) {
  const data = buckets.map((b) => ({ key: b.key, label: LABELS[b.key] || b.key, amount: Number(b.amount) }))
  const gridColor = token('--color-border', '#DCE3E0')
  const textColor = token('--color-text-muted', '#5E6E6A')
  return <div className="trend-chart aging-chart" role="img" aria-label="Receivables aging chart: amount outstanding per age bucket">
    <ResponsiveContainer width="100%" height={280}>
      <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={gridColor} strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="label"
          tick={{ fill: textColor, fontSize: 12 }}
          interval={0}
          label={{ value: 'Age (days)', position: 'insideBottom', offset: -2, fill: textColor, fontSize: 11 }}
          height={40}
        />
        <YAxis tickFormatter={compactMoney} tick={{ fill: textColor, fontSize: 12 }} width={56} />
        <Tooltip content={<AgingTooltip />} />
        <Bar dataKey="amount" name="Outstanding" radius={[3, 3, 0, 0]}>
          {data.map((d) => <Cell key={d.key} fill={token(...(COLOR_VARS[d.key] || COLOR_VARS.opening))} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  </div>
}
