import Icon from './Icon'

// Compact page list: 1 … 4 5 6 … 20
export function pageItems(page, totalPages) {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1)
  const items = new Set([1, totalPages, page - 1, page, page + 1])
  if (page <= 3) { items.add(2); items.add(3); items.add(4) }
  if (page >= totalPages - 2) { items.add(totalPages - 1); items.add(totalPages - 2); items.add(totalPages - 3) }
  const sorted = [...items].filter((n) => n >= 1 && n <= totalPages).sort((a, b) => a - b)
  const out = []
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push('gap')
    out.push(n)
  })
  return out
}

export default function Pagination({ page = 1, count = 0, pageSize = 25, onPageChange }) {
  if (!count || count <= pageSize) return null
  const totalPages = Math.ceil(count / pageSize)
  const current = Math.min(Math.max(page, 1), totalPages)
  const from = (current - 1) * pageSize + 1
  const to = Math.min(current * pageSize, count)
  const go = (n) => { if (n >= 1 && n <= totalPages && n !== current) onPageChange?.(n) }
  let gapKey = 0

  return (
    <nav className="ui-pagination" aria-label="Pagination">
      <span>Showing {from}–{to} of {count}</span>
      <div className="ui-pagination-nav">
        <button type="button" className="btn btn-ghost btn-sm" disabled={current <= 1} onClick={() => go(current - 1)}>
          <Icon name="chevron-left" size={14} /> Prev
        </button>
        {pageItems(current, totalPages).map((item) => item === 'gap'
          ? <span key={`gap-${gapKey++}`} className="ui-pagination-gap" aria-hidden="true">…</span>
          : <button
              key={item}
              type="button"
              className="btn btn-ghost btn-sm"
              aria-current={item === current ? 'page' : undefined}
              aria-label={`Page ${item}`}
              onClick={() => go(item)}
            >{item}</button>)}
        <button type="button" className="btn btn-ghost btn-sm" disabled={current >= totalPages} onClick={() => go(current + 1)}>
          Next <Icon name="chevron-right" size={14} />
        </button>
      </div>
    </nav>
  )
}
