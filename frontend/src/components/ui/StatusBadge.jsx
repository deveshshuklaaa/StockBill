const TONES = {
  POSTED: 'success', PAID: 'success', ACTIVE: 'success', COMPLETED: 'success',
  PARTIAL: 'warning', LOW_STOCK: 'warning', PENDING: 'warning',
  UNPAID: 'danger', OVERDUE: 'danger', OUT_OF_STOCK: 'danger', CANCELLED: 'danger',
  DRAFT: 'neutral', INACTIVE: 'neutral', ARCHIVED: 'neutral',
  IN_TRANSIT: 'info',
}

export const STATUS_TONES = TONES

export function statusTone(status) {
  return TONES[String(status ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_')] || 'neutral'
}

export function prettifyStatus(status) {
  const text = String(status ?? '').trim().replace(/[_\s-]+/g, ' ').toLowerCase()
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : ''
}

export default function StatusBadge({ status, label, className = '' }) {
  const key = String(status ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_')
  const tone = statusTone(status)
  const struck = key === 'CANCELLED' ? ' status-badge-struck' : ''
  return (
    <span className={`status-badge status-badge-${tone}${struck} ${className}`.trim()} data-tone={tone}>
      {label ?? prettifyStatus(status)}
    </span>
  )
}
