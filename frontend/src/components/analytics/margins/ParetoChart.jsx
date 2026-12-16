import { Bar, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { compactMoney, money } from '../SalesTrendChart'
import { pct, qtyText, token, truncate } from './chartUtils'

function MoverTooltip({ active, payload, metric }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  return <div className="mover-tooltip">
    <strong>{p.name}</strong>
    <dl>
      <dt>{metric === 'qty' ? 'Quantity' : metric === 'margin' ? 'Margin' : 'Revenue'}</dt>
      <dd>{metric === 'qty' ? qtyText(p.value) : money(p.value)}</dd>
      <dt>Share</dt><dd>{pct(p.share_pct)}</dd>
      <dt>Cumulative</dt><dd>{pct(p.cumulative_pct)}</dd>
    </dl>
  </div>
}

export default function ParetoChart({ rows, metric }) {
  const data = rows.map((r) => ({
    ...r,
    name: r.product.name,
    value: Number(r.value),
    cumulative: r.cumulative_pct === null || r.cumulative_pct === undefined ? null : Number(r.cumulative_pct),
  }))
  const barColor = token('--color-primary', '#0F5E57')
  const lineColor = token('--color-accent', '#F2B84B')
  const gridColor = token('--color-border', '#DCE3E0')
  const textColor = token('--color-text-muted', '#5E6E6A')
  const axisFmt = metric === 'qty' ? (v) => qtyText(v) : compactMoney
  return <div className="margin-chart" role="img" aria-label="Pareto chart: bars show value per product, the line shows cumulative share">
    <ResponsiveContainer width="100%" height={340}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={gridColor} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="name" tickFormatter={(v) => truncate(v, 10)} tick={{ fill: textColor, fontSize: 11 }} interval={0} angle={-35} textAnchor="end" height={70} />
        <YAxis yAxisId="left" tickFormatter={axisFmt} tick={{ fill: textColor, fontSize: 12 }} width={56} />
        <YAxis yAxisId="right" orientation="right" domain={[0, 100]} tickFormatter={(v) => `${v}%`} tick={{ fill: textColor, fontSize: 12 }} width={44} />
        <Tooltip content={<MoverTooltip metric={metric} />} />
        <Legend verticalAlign="top" />
        <ReferenceLine yAxisId="right" y={80} stroke={textColor} strokeDasharray="4 4" label={{ value: '80%', fill: textColor, fontSize: 11, position: 'insideTopRight' }} />
        <Bar yAxisId="left" dataKey="value" name="Value" fill={barColor} radius={[3, 3, 0, 0]} />
        <Line yAxisId="right" dataKey="cumulative" name="Cumulative %" type="monotone" stroke={lineColor} strokeWidth={2} dot={{ r: 2 }} connectNulls={false} />
      </ComposedChart>
    </ResponsiveContainer>
  </div>
}
