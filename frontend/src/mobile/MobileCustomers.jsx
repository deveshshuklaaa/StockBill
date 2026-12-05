import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchCustomers, rows } from '../api/customers'
import StatusMessage from '../components/StatusMessage'
import { ChevronIcon } from './icons'
import { Empty, money, ScreenHeader, SearchField } from './ui'

// Customers & dues: searchable cards with each customer's outstanding
// balance (from the customers list endpoint). Tapping opens the customer.
export default function MobileCustomers() {
  const [searchParams] = useSearchParams()
  const forPayment = searchParams.get('pay') === '1'
  const [search, setSearch] = useState('')
  const [customers, setCustomers] = useState([])
  const [page, setPage] = useState(1)
  const [hasNext, setHasNext] = useState(false)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const latest = useRef(0)

  useEffect(() => {
    const request = ++latest.current
    setBusy(true); setError('')
    fetchCustomers({ page, search, isActive: 'true' })
      .then((data) => {
        if (request !== latest.current) return
        setCustomers((current) => (page === 1 ? rows(data) : [...current, ...rows(data)]))
        setHasNext(Boolean(data?.next))
        setTotal(Number(data?.count ?? rows(data).length))
      })
      .catch((err) => { if (request === latest.current) setError(apiErrorMessage(err)) })
      .finally(() => { if (request === latest.current) setBusy(false) })
  }, [page, search])

  function onSearch(value) {
    if (value === search) return
    setSearch(value)
    setPage(1)
  }

  return <section className="m-screen">
    <ScreenHeader eyebrow="Customers & dues" title="Customers" />
    {forPayment && <p className="m-banner">Pick a customer to record their payment.</p>}
    <StatusMessage>{error}</StatusMessage>
    <SearchField label="Search customers" placeholder="Name, phone or GSTIN" onSearch={onSearch} />
    <p className="m-count">{busy && page === 1 ? 'Loading customers…' : `${total} customer${total === 1 ? '' : 's'}`}</p>

    {!busy && customers.length === 0 ? <Empty>{search ? 'No customers match your search.' : 'No customers yet.'}</Empty> : <ul className="m-list">
      {customers.map((customer) => {
        const owes = Number(customer.outstanding_balance) > 0
        return <li key={customer.id}>
          <Link to={`/customers/${customer.id}${forPayment ? '?pay=1' : ''}`} className="m-card m-card-row">
            <span className="m-card-main">
              <span className="m-card-title">{customer.name}</span>
              <span className="m-card-sub">{customer.contact_info || customer.gstin || (customer.customer_type === 'B2B' ? 'Business' : 'Retail')}</span>
            </span>
            <span className="m-card-end">
              <span className={owes ? 'm-amount m-amount-due' : 'm-amount m-amount-clear'}>{owes ? money(customer.outstanding_balance) : 'No dues'}</span>
              <ChevronIcon className="m-chevron" />
            </span>
          </Link>
        </li>
      })}
    </ul>}
    {hasNext && <button type="button" className="m-btn m-btn-block" disabled={busy} onClick={() => setPage((p) => p + 1)}>{busy ? 'Loading…' : 'Load more'}</button>}
  </section>
}
