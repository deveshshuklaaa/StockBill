import { StatusBadge } from '../ui'

// Shared by the Customer segments page and the customer detail panel.
// Contract: divya_enterprises/analytics/API.md "Phase 2 endpoints".

export const SEGMENT_ORDER = ['champion', 'regular', 'at_risk', 'occasional', 'dormant']

export const SEGMENTS = {
  champion: { label: 'Champion', tone: 'ACTIVE', hint: 'Buys recently, often and a lot' },
  regular: { label: 'Regular', tone: 'IN_TRANSIT', hint: 'Buys recently and fairly often' },
  at_risk: { label: 'At risk', tone: 'PENDING', hint: 'Used to buy a lot, has not bought lately' },
  occasional: { label: 'Occasional', tone: 'DRAFT', hint: 'Buys now and then' },
  dormant: { label: 'Dormant', tone: 'ARCHIVED', hint: 'No purchase in over 180 days' },
}

export function segmentLabel(segment) {
  return SEGMENTS[segment]?.label ?? segment ?? ''
}

export default function SegmentBadge({ segment }) {
  if (!segment) return null
  const info = SEGMENTS[segment]
  return <span title={info?.hint}>
    <StatusBadge status={info?.tone ?? 'DRAFT'} label={segmentLabel(segment)} />
  </span>
}

// The at-risk list compares a customer with their own history (not with other customers).
export function BuyingLessBadge() {
  return <StatusBadge status="PENDING" label="Buying less than usual" />
}

// Turns at-risk `reasons` codes into sentences, e.g. "Orders down 81.9% (0.13/week now vs 0.69/week usual)".
export function riskReasonText(row, formatMoney) {
  const out = []
  if (!row) return out
  const reasons = row.reasons ?? []
  if (reasons.includes('orders')) {
    let text = `Orders down ${row.order_drop_pct}%`
    if (row.recent && row.baseline) text += ` (${row.recent.orders_per_week}/week now vs ${row.baseline.orders_per_week}/week usual)`
    out.push(text)
  }
  if (reasons.includes('value')) {
    let text = `Spend down ${row.value_drop_pct}%`
    if (row.recent && row.baseline && formatMoney) {
      text += ` (${formatMoney(row.recent.value_per_week)}/week now vs ${formatMoney(row.baseline.value_per_week)}/week usual)`
    }
    out.push(text)
  }
  return out
}
