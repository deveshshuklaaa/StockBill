import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchInvoices, rows } from '../api/invoices'
import StatusMessage from '../components/StatusMessage'
import { invoiceLabel } from '../utils/format'
import { ChevronIcon, PlusIcon } from './icons'
import { Empty, money, PAYMENT_STATUS_LABELS, ScreenHeader, SearchField, shortDate } from './ui'

const FILTERS = [['', 'All'], ['POSTED', 'Posted'], ['DRAFT', 'Drafts'], ['CANCELLED', 'Cancelled']]

// Orders tab: the invoice history as cards (same /invoices/ endpoint and
// filters as the desktop Invoices page). Drafts open in the editor.
export default function MobileOrders() {
  const [search, setSearch] = useState('')
  const [state, setState] = useState('')
  const [page, setPage] = useState(1)
  const [invoices, setInvoices] = useState([])
  const [hasNext, setHasNext] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const latest = useRef(0)

  useEffect(() => {
    const request = ++latest.current
    setBusy(true); setError('')
    fetchInvoices({ page, search, state })
      .then((data) => {
        if (request !== latest.current) return
        setInvoices((current) => (page === 1 ? rows(data) : [...current, ...rows(data)]))
        setHasNext(Boolean(data?.next))
      })
      .catch((err) => { if (request === latest.current) setError(apiErrorMessage(err)) })
      .finally(() => { if (request === latest.current) setBusy(false) })
  }, [page, search, state])

  return <section className="m-screen">
    <ScreenHeader eyebrow="Billing" title="Orders">
      <Link to="/invoices/new" className="m-btn m-btn-primary"><PlusIcon className="m-icon m-icon-sm" />New</Link>
    </ScreenHeader>
    <StatusMessage>{error}</StatusMessage>
    <SearchField label="Search orders" placeholder="Invoice no. or customer" onSearch={(value) => { if (value !== search) { setSearch(value); setPage(1) } }} />
    <div className="m-chips m-filter-chips" role="group" aria-label="Order status">
      {FILTERS.map(([value, label]) => <button key={value || 'all'} type="button" className={state === value ? 'm-chip selected' : 'm-chip'} aria-pressed={state === value} onClick={() => { setState(value); setPage(1) }}>{label}</button>)}
    </div>

    {busy && page === 1 ? <div className="m-empty">Loading orders…</div> : invoices.length === 0 ? <Empty>{search || state ? 'No orders match.' : 'No orders yet.'}</Empty> : <ul className="m-list">
      {invoices.map((invoice) => <li key={invoice.id}>
        <Link to={invoice.state === 'DRAFT' ? `/invoices/new?edit=${invoice.id}` : `/invoices/${invoice.id}`} className={invoice.state === 'CANCELLED' ? 'm-card m-card-row m-card-muted' : 'm-card m-card-row'}>
          <span className="m-card-main">
            <span className="m-card-title">{invoice.customer_name || 'Walk-in'}</span>
            <span className="m-card-sub">{invoiceLabel(invoice)} · {shortDate(invoice.invoice_date)}</span>
          </span>
          <span className="m-card-end">
            <span className="m-card-end-stack">
              <strong className="m-amount">{money(invoice.total_amount)}</strong>
              {invoice.state === 'POSTED'
                ? <span className={invoice.payment_status === 'paid' ? 'm-pill m-pill-ok' : 'm-pill m-pill-warn'}>{PAYMENT_STATUS_LABELS[invoice.payment_status] || invoice.payment_status}</span>
                : <span className="m-pill">{invoice.state === 'DRAFT' ? 'Draft' : 'Cancelled'}</span>}
            </span>
            <ChevronIcon className="m-chevron" />
          </span>
        </Link>
      </li>)}
    </ul>}
    {hasNext && <button type="button" className="m-btn m-btn-block" disabled={busy} onClick={() => setPage((p) => p + 1)}>{busy ? 'Loading…' : 'Load more'}</button>}
  </section>
}
