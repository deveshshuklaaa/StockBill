import { Bar, CartesianGrid, Cell, ComposedChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { compactMoney, money } from '../SalesTrendChart'
import { pct, token, truncate } from './chartUtils'

function MarginTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  return <div className="mover-tooltip">
    <strong>{p.name}</strong>
    <dl>
      <dt>Margin</dt><dd>{money(p.margin)}</dd>
      <dt>Margin %</dt><dd>{pct(p.margin_pct)}</dd>
      <dt>Revenue</dt><dd>{money(p.revenue)}</dd>
    </dl>
  </div>
}

// Horizontal bars: margin ₹ for the first rows in the current sort order.
export default function MarginsChart({ rows, label = 'items' }) {
  const data = rows.slice(0, 10).map((r) => ({ ...r, name: r.key.name, margin: Number(r.margin) }))
  const good = token('--color-primary', '#0F5E57')
  const bad = token('--color-danger', '#B42318')
  const gridColor = token('--color-border', '#DCE3E0')
  const textColor = token('--color-text-muted', '#5E6E6A')
  return <div className="margin-chart" role="img" aria-label={`Margin in rupees for the top ${data.length} ${label}`}>
    <p className="margin-chart-title">Top {data.length} by current sort, margin ₹</p>
    <ResponsiveContainer width="100%" height={Math.max(160, data.length * 32 + 40)}>
      <ComposedChart data={data} layout="vertical" margin={{ top: 4, right: 12, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={gridColor} strokeDasharray="3 3" horizontal={false} />
        <XAxis type="number" tickFormatter={compactMoney} tick={{ fill: textColor, fontSize: 12 }} />
        <YAxis type="category" dataKey="name" width={110} tickFormatter={(v) => truncate(v, 16)} tick={{ fill: textColor, fontSize: 12 }} interval={0} />
        <Tooltip content={<MarginTooltip />} />
        <Bar dataKey="margin" name="Margin" radius={[0, 3, 3, 0]}>
          {data.map((d, i) => <Cell key={i} fill={d.margin < 0 ? bad : good} />)}
        </Bar>
      </ComposedChart>
    </ResponsiveContainer>
  </div>
}
