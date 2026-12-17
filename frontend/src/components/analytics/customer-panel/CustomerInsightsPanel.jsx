import { useEffect, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { fetchCustomerInsights } from '../../../api/analytics'
import { Spinner } from '../../ui'
import NotEnoughData from '../NotEnoughData'
import { compactMoney, money } from '../SalesTrendChart'
import SegmentBadge, { BuyingLessBadge, riskReasonText } from '../SegmentBadge'
import './CustomerInsightsPanel.css'

function token(name, fallback) {
  if (typeof document === 'undefined') return fallback
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

function monthLabel(period) {
  const [y, m] = String(period).split('-').map(Number)
  return new Date(y, (m || 1) - 1, 1).toLocaleString('en-US', { month: 'short' })
}

const dash = (v) => (v === null || v === undefined || v === '' ? '—' : v)

function Stat({ label, value, hint, warn }) {
  return <div className={warn ? 'cust-insights-stat is-warn' : 'cust-insights-stat'}>
    <dt>{label}</dt>
    <dd>{value}{hint && <small>{hint}</small>}</dd>
  </div>
}

function TrendTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  return <div className="trend-tooltip"><strong>{p.label}</strong><div>{money(p.value)}</div></div>
}

export default function CustomerInsightsPanel({ customerId }) {
  const [state, setState] = useState({ status: 'loading', data: null })

  useEffect(() => {
    let live = true
    fetchCustomerInsights(customerId)
      .then((data) => { if (live) setState({ status: 'ready', data }) })
      .catch(() => { if (live) setState({ status: 'error', data: null }) })
    return () => { live = false }
  }, [customerId])

  if (state.status === 'error') return null
  if (state.status === 'loading') {
    return <section className="cust-insights cust-insights-loading" aria-label="Insights"><Spinner label="Loading insights..." /></section>
  }

  const { data } = state
  const atRisk = data.at_risk
  const isAtRisk = atRisk?.status === 'at_risk'
  const reasons = isAtRisk ? riskReasonText(atRisk, money) : []
  const creditDays = Number(data.customer?.credit_days || 0)
  const avgPay = data.payments?.avg_days_to_pay
  const slow = avgPay != null && creditDays > 0 && Number(avgPay) > creditDays
  const share = data.mix?.credit_share_pct
  const chartData = (data.trend || []).map((t) => ({ label: monthLabel(t.period), value: Number(t.value) }))
  const gridColor = token('--color-border', '#DCE3E0')
  const textColor = token('--color-text-muted', '#5E6E6A')

  return <section className="cust-insights" aria-labelledby="cust-insights-title">
    <div className="cust-insights-head">
      <h2 id="cust-insights-title">Insights</h2>
      {data.rfm?.segment && <SegmentBadge segment={data.rfm.segment} />}
      {isAtRisk && <BuyingLessBadge />}
    </div>
    {reasons.length > 0 && <ul className="cust-insights-reasons">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
    {atRisk?.status === 'building_baseline' && <p className="cust-insights-muted">Not enough history yet to compare with usual buying</p>}

    <dl className="cust-insights-stats">
      <Stat label="Orders in last 12 months" value={dash(data.orders?.last_365)} />
      <Stat label="Average days between orders" value={dash(data.orders?.avg_days_between)} />
      <Stat
        label="Average days to pay"
        value={dash(avgPay)}
        hint={creditDays > 0 ? `terms: ${creditDays} days` : undefined}
        warn={slow}
      />
      <Stat label="Credit share of sales" value={share == null ? '—' : `${share}%`} />
    </dl>

    {data.enough_data ? <div className="trend-chart cust-insights-chart" role="img" aria-label="Purchase value per month for the last 12 months">
      <ResponsiveContainer width="100%" height={180}>
        <BarChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={gridColor} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="label" tick={{ fill: textColor, fontSize: 11 }} interval={0} />
          <YAxis tickFormatter={compactMoney} tick={{ fill: textColor, fontSize: 11 }} width={48} />
          <Tooltip content={<TrendTooltip />} />
          <Bar dataKey="value" name="Purchases" fill={token('--color-primary', '#0F5E57')} radius={[3, 3, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div> : <NotEnoughData />}
  </section>
}
