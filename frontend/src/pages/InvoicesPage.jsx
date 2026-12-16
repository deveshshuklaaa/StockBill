import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { deleteDraftInvoice, fetchInvoices, printInvoicePdf } from '../api/invoices'
import InvoiceItemSummaryModal from '../components/InvoiceItemSummaryModal'
import StatusMessage from '../components/StatusMessage'
import { useToast } from '../components/Toast'
import { EmptyState, Icon, PageHeader, Pagination, Spinner, StatusBadge } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useConfirm } from '../hooks/useConfirm'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { invoiceLabel, formatDate } from '../utils/format'

const PAGE_SIZE = 25

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

export default function InvoicesPage() {
  const { user } = useAuth()
  const location = useLocation()
  const toast = useToast()
  const confirm = useConfirm()
  const [invoices, setInvoices] = useState([])
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)
  const [stateFilter, setStateFilter] = useState('')
  const [paymentFilter, setPaymentFilter] = useState('')
  const [fromFilter, setFromFilter] = useState('')
  const [toFilter, setToFilter] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selectedIds, setSelectedIds] = useState([])
  const [summaryOpen, setSummaryOpen] = useState(false)
  const latestLoad = useRef(0)

  useEffect(() => {
    if (location.state?.successMessage) {
      toast.success(location.state.successMessage)
      window.history.replaceState({}, document.title)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state])

  useEffect(() => {
    const requestId = ++latestLoad.current
    setBusy(true); setError('')
    fetchInvoices({
      page,
      search,
      state: stateFilter,
      paymentType: paymentFilter,
      from: fromFilter,
      to: toFilter,
    })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setInvoices(data.results || [])
        setTotal(data.count || 0)
      })
      .catch((err) => {
        if (requestId !== latestLoad.current) return
        if (err?.response?.status === 404 && page > 1) { setPage(1); return }
        setError(apiErrorMessage(err))
      })
      .finally(() => { if (requestId === latestLoad.current) setBusy(false) })
  }, [page, search, stateFilter, paymentFilter, fromFilter, toFilter])

  async function handlePrint(id, copy, invoiceNumber) {
    try {
      await printInvoicePdf(id, { copy, invoiceNumber })
    } catch (err) {
      toast.error(apiErrorMessage(err))
    }
  }

  const postedInvoicesOnPage = invoices.filter((inv) => inv.state === 'POSTED')
  const allPostedSelected = postedInvoicesOnPage.length > 0 && postedInvoicesOnPage.every((inv) => selectedIds.includes(inv.id))

  function toggleSelectAllOnPage() {
    if (allPostedSelected) {
      const pagePostedIds = new Set(postedInvoicesOnPage.map((inv) => inv.id))
      setSelectedIds((prev) => prev.filter((id) => !pagePostedIds.has(id)))
    } else {
      setSelectedIds((prev) => {
        const set = new Set(prev)
        postedInvoicesOnPage.forEach((inv) => set.add(inv.id))
        return Array.from(set)
      })
    }
  }

  function toggleSelectInvoice(id) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]))
  }

  const isAdmin = user?.role === 'admin' || user?.normalized_role === 'admin'
  const canDeleteDraft = (inv) => inv.state === 'DRAFT' && (isAdmin || !inv.created_by || inv.created_by === user?.id)

  async function handleDeleteDraft(invoice) {
    const ok = await confirm({
      title: 'Delete draft invoice?',
      body: 'This will permanently remove this draft invoice and its line items. This action cannot be undone.',
      tone: 'danger',
      confirmLabel: 'Yes, delete',
    })
    if (!ok) return
    try {
      await deleteDraftInvoice(invoice.id)
      setInvoices((prev) => prev.filter((inv) => inv.id !== invoice.id))
      setTotal((prev) => Math.max(0, prev - 1))
      setSelectedIds((prev) => prev.filter((id) => id !== invoice.id))
      toast.success(`Draft invoice ${invoiceLabel(invoice)} deleted successfully.`)
    } catch (err) {
      toast.error(apiErrorMessage(err))
    }
  }

  const filtersActive = search || stateFilter || paymentFilter || fromFilter || toFilter
  const summaryHint = selectedIds.length === 0 ? 'Select one or more posted invoices to build an item-wise summary.' : undefined

  return <section className="page-section">
    <PageHeader
      eyebrow="Billing / sales history"
      title="Invoices"
      subtitle="Sales invoices with payment status and stock effect history."
      actions={<>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={selectedIds.length === 0}
          title={summaryHint}
          onClick={() => setSummaryOpen(true)}
        >
          <Icon name="file" /> {selectedIds.length > 0 ? `Item-wise Summary (${selectedIds.length})` : 'Item-wise Summary'}
        </button>
        <Link className="btn btn-primary" to="/invoices/new"><Icon name="plus" /> New invoice</Link>
      </>}
    />
    <StatusMessage type="error">{error}</StatusMessage>

    <div className="table-frame">
      <div className="list-toolbar">
        <div className="list-filters">
          <label className="filter-field">Search<input type="search" value={searchInput} onChange={(e) => { setSearchInput(e.target.value); setPage(1) }} placeholder="Invoice no, customer" aria-label="Search invoices" /></label>
          <label className="filter-field">Status<select value={stateFilter} onChange={(e) => { setStateFilter(e.target.value); setPage(1) }} aria-label="Filter by status"><option value="">All</option><option value="POSTED">Posted</option><option value="DRAFT">Draft</option><option value="CANCELLED">Cancelled</option></select></label>
          <label className="filter-field">Payment<select value={paymentFilter} onChange={(e) => { setPaymentFilter(e.target.value); setPage(1) }} aria-label="Filter by payment type"><option value="">All</option><option value="cash">Cash</option><option value="credit">Credit</option></select></label>
          <label className="filter-field">From<input type="date" value={fromFilter} onChange={(e) => { setFromFilter(e.target.value); setPage(1) }} aria-label="From date" /></label>
          <label className="filter-field">To<input type="date" value={toFilter} onChange={(e) => { setToFilter(e.target.value); setPage(1) }} aria-label="To date" /></label>
        </div>
        <div className="list-summary">
          <span>{busy ? 'Loading invoices...' : `${total} invoice${total === 1 ? '' : 's'}`}</span>
          {selectedIds.length > 0 && (
            <span className="selection-note">
              Selected: {selectedIds.length} invoice{selectedIds.length === 1 ? '' : 's'}
              <button type="button" className="btn btn-link btn-sm" onClick={() => setSelectedIds([])} aria-label="Clear selected invoices">Clear</button>
            </span>
          )}
        </div>
      </div>
      {busy ? <div className="empty-state"><Spinner label="Loading invoices..." /></div> : invoices.length === 0 ? (
        <EmptyState
          icon="receipt"
          title={filtersActive ? 'No invoices match your filters.' : 'No invoices yet. Create your first sale.'}
          action={!filtersActive && <Link className="btn btn-primary btn-sm" to="/invoices/new"><Icon name="plus" /> New invoice</Link>}
        />
      ) : <div className="table-scroll"><table className="invoice-list-table">
        <thead><tr>
          <th className="col-check">
            <input
              type="checkbox"
              aria-label="Select all posted invoices on page"
              checked={allPostedSelected}
              onChange={toggleSelectAllOnPage}
              disabled={postedInvoicesOnPage.length === 0}
            />
          </th>
          <th>Invoice</th><th>Date</th><th>Customer</th><th>Payment</th><th>Payment status</th><th className="col-amount">Total</th><th>State</th><th><span className="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>{invoices.map((invoice) => <tr key={invoice.id} className={invoice.state === 'CANCELLED' ? 'archived-row' : ''}>
          <td className="col-check">
            <input
              type="checkbox"
              aria-label={`Select invoice ${invoiceLabel(invoice)}`}
              checked={selectedIds.includes(invoice.id)}
              onChange={() => toggleSelectInvoice(invoice.id)}
              disabled={invoice.state !== 'POSTED'}
              title={invoice.state !== 'POSTED' ? 'Only posted invoices can be selected for item summary' : ''}
            />
          </td>
          <td className="col-nowrap">
            <Link
              className="btn btn-link btn-sm"
              to={invoice.state === 'DRAFT' ? `/invoices/new?edit=${invoice.id}` : `/invoices/${invoice.id}`}
            >
              <strong>{invoiceLabel(invoice)}</strong>
            </Link>
          </td>
          <td className="col-nowrap">{formatDate(invoice.invoice_date)}</td>
          <td className="col-customer">{invoice.customer_name || 'Walk-in'}</td>
          <td><span className="type-chip">{invoice.payment_type}</span></td>
          <td><StatusBadge status={invoice.payment_status} /></td>
          <td className="col-amount col-nowrap"><strong>{money(invoice.total_amount)}</strong></td>
          <td><StatusBadge status={invoice.state} /></td>
          <td>
            <div className="row-actions">
              {invoice.state === 'DRAFT' ? (
                <>
                  <Link
                    className="btn btn-link btn-sm"
                    to={`/invoices/new?edit=${invoice.id}`}
                    aria-label={`View / Edit draft invoice ${invoiceLabel(invoice)}`}
                  >
                    <Icon name="edit" size={14} /> View / Edit
                  </Link>
                  {canDeleteDraft(invoice) && (
                    <button
                      type="button"
                      className="btn btn-link btn-sm btn-link-danger"
                      onClick={() => handleDeleteDraft(invoice)}
                      aria-label={`Delete draft invoice ${invoiceLabel(invoice)}`}
                    >
                      <Icon name="trash" size={14} /> Delete Draft
                    </button>
                  )}
                </>
              ) : (
                <Link className="btn btn-link btn-sm" to={`/invoices/${invoice.id}`}><Icon name="eye" size={14} /> View</Link>
              )}
              {invoice.state === 'POSTED' && (
                <span className="print-group" role="group" aria-label={`Print invoice ${invoiceLabel(invoice)}`}>
                  <Icon name="print" size={14} />
                  <button type="button" className="btn btn-link btn-sm" onClick={() => handlePrint(invoice.id, 'original', invoice.invoice_number)} aria-label={`Print original invoice ${invoiceLabel(invoice)}`}>Original</button>
                  <button type="button" className="btn btn-link btn-sm" onClick={() => handlePrint(invoice.id, 'duplicate', invoice.invoice_number)} aria-label={`Print duplicate invoice ${invoiceLabel(invoice)}`}>Duplicate</button>
                  <button type="button" className="btn btn-link btn-sm" onClick={() => handlePrint(invoice.id, 'reprint', invoice.invoice_number)} aria-label={`Print reprint invoice ${invoiceLabel(invoice)}`}>Reprint</button>
                </span>
              )}
              {invoice.state === 'CANCELLED' && invoice.replacement_invoice && (
                <Link className="btn btn-link btn-sm" to={`/invoices/${invoice.replacement_invoice}`} aria-label={`View replacement for invoice ${invoiceLabel(invoice)}`}>Replacement →</Link>
              )}
              {invoice.amended_from_invoice && (
                <Link className="btn btn-link btn-sm" to={`/invoices/${invoice.amended_from_invoice}`} aria-label={`View original invoice for ${invoiceLabel(invoice)}`}>← Original</Link>
              )}
            </div>
          </td>
        </tr>)}</tbody>
      </table></div>}
      <Pagination page={page} count={total} pageSize={PAGE_SIZE} onPageChange={(n) => { if (!busy) setPage(n) }} />
    </div>
    {!user && <div className="empty-state">Session expired.</div>}

    <InvoiceItemSummaryModal
      isOpen={summaryOpen}
      onClose={() => setSummaryOpen(false)}
      selectedIds={selectedIds}
    />
  </section>
}
