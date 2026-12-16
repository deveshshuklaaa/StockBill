import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { deletePurchase, fetchPurchases } from '../api/purchases'
import { fetchAllSuppliers } from '../api/suppliers'
import StatusMessage from '../components/StatusMessage'
import { useToast } from '../components/Toast'
import { EmptyState, Icon, PageHeader, Pagination, Spinner, StatusBadge } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useConfirm } from '../hooks/useConfirm'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { formatDate } from '../utils/format'

const PAGE_SIZE = 25

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// 2026-09-12 -> 12-09-2026
export default function PurchasesPage() {
  const { user } = useAuth()
  const toast = useToast()
  const confirm = useConfirm()
  const isAdmin = user?.role === 'admin'
  const [purchases, setPurchases] = useState([])
  const [suppliers, setSuppliers] = useState([])
  const [stateFilter, setStateFilter] = useState('')
  const [supplierFilter, setSupplierFilter] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const latestLoad = useRef(0)

  useEffect(() => {
    fetchAllSuppliers().then(setSuppliers).catch(() => {})
  }, [])

  useEffect(() => {
    const requestId = ++latestLoad.current
    setBusy(true); setError('')
    fetchPurchases({ page, state: stateFilter, supplier: supplierFilter, search })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setPurchases(Array.isArray(data) ? data : data.results || [])
        setTotal(Number(data.count ?? 0))
      })
      .catch((err) => {
        if (requestId !== latestLoad.current) return
        if (err?.response?.status === 404 && page > 1) { setPage(1); return }
        setError(apiErrorMessage(err))
      })
      .finally(() => { if (requestId === latestLoad.current) setBusy(false) })
  }, [page, stateFilter, supplierFilter, search])

  async function handleDeleteDraft(purchase) {
    const label = purchase.purchase_number || `Draft #${purchase.id}`
    const ok = await confirm({
      title: 'Delete draft purchase?',
      body: `Are you sure you want to permanently delete draft purchase ${label} from supplier ${purchase.supplier_name}?`,
      tone: 'danger',
      confirmLabel: 'Yes, delete',
    })
    if (!ok) return
    try {
      await deletePurchase(purchase.id)
      setPurchases((prev) => prev.filter((p) => p.id !== purchase.id))
      setTotal((prev) => Math.max(0, prev - 1))
      toast.success(`Draft purchase ${purchase.purchase_number || `#${purchase.id}`} deleted successfully.`)
    } catch (err) {
      toast.error(apiErrorMessage(err))
    }
  }

  const filtersActive = search || stateFilter || supplierFilter

  return <section className="page-section">
    <PageHeader
      eyebrow="Purchasing / goods inward"
      title="Purchases"
      subtitle="Supplier invoices, stock receipts, and weighted-average cost updates."
      actions={isAdmin && <Link className="btn btn-primary" to="/purchases/new"><Icon name="plus" /> New purchase</Link>}
    />
    <StatusMessage>{error}</StatusMessage>

    <div className="table-frame">
      <div className="list-toolbar">
        <div className="list-filters">
          <label className="filter-field">Search<input type="search" value={searchInput} onChange={(e) => { setSearchInput(e.target.value); setPage(1) }} placeholder="PI no, bill no, supplier" aria-label="Search purchases" /></label>
          <label className="filter-field">Status<select value={stateFilter} onChange={(e) => { setStateFilter(e.target.value); setPage(1) }} aria-label="Filter by status"><option value="">All</option><option value="DRAFT">Draft</option><option value="POSTED">Posted</option><option value="CANCELLED">Cancelled</option></select></label>
          <label className="filter-field">Supplier<select value={supplierFilter} onChange={(e) => { setSupplierFilter(e.target.value); setPage(1) }} aria-label="Filter by supplier"><option value="">All</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        </div>
        <div className="list-summary"><span>{busy ? 'Loading purchases...' : `${total} purchase${total === 1 ? '' : 's'}`}</span></div>
      </div>
      {busy ? <div className="empty-state"><Spinner label="Loading purchases..." /></div> : purchases.length === 0 ? (
        <EmptyState
          icon="truck"
          title={filtersActive ? 'No purchases match your filters.' : 'No purchases yet. Record your first supplier invoice.'}
          action={!filtersActive && isAdmin && <Link className="btn btn-primary btn-sm" to="/purchases/new"><Icon name="plus" /> New purchase</Link>}
        />
      ) : <div className="table-scroll"><table>
        <thead><tr><th>Purchase</th><th>Supplier</th><th>Date</th><th>Bill no</th><th>Warehouse</th><th className="col-amount">Taxable</th><th className="col-amount">Total</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>{purchases.map((purchase) => <tr key={purchase.id} className={purchase.state === 'CANCELLED' ? 'archived-row' : ''}>
          <td className="col-nowrap">
            <Link className="btn btn-link btn-sm" to={purchase.state === 'DRAFT' ? `/purchases/new?edit=${purchase.id}` : `/purchases/${purchase.id}`}>
              <strong>{purchase.purchase_number || `Draft #${purchase.id}`}</strong>
            </Link>
          </td>
          <td className="col-customer">{purchase.supplier_name}</td>
          <td className="col-nowrap">{formatDate(purchase.invoice_date)}</td>
          <td><code>{purchase.supplier_invoice_no || '-'}</code></td>
          <td>{purchase.warehouse_name}</td>
          <td className="col-amount">{money(purchase.taxable_total)}</td>
          <td className="col-amount"><strong>{money(purchase.total_amount)}</strong></td>
          <td><StatusBadge status={purchase.state} /></td>
          <td>
            <div className="row-actions">
              {purchase.state === 'DRAFT' ? (
                <>
                  <Link
                    className="btn btn-link btn-sm"
                    to={`/purchases/new?edit=${purchase.id}`}
                    aria-label={`View / Edit draft purchase ${purchase.purchase_number || purchase.id}`}
                  >
                    <Icon name="edit" size={14} /> View / Edit
                  </Link>
                  {isAdmin && (
                    <button
                      type="button"
                      className="btn btn-link btn-sm btn-link-danger"
                      onClick={() => handleDeleteDraft(purchase)}
                      aria-label={`Delete draft purchase ${purchase.purchase_number || purchase.id}`}
                    >
                      <Icon name="trash" size={14} /> Delete
                    </button>
                  )}
                </>
              ) : (
                <Link
                  className="btn btn-link btn-sm"
                  to={`/purchases/${purchase.id}`}
                  aria-label={`View purchase ${purchase.purchase_number || purchase.id}`}
                >
                  <Icon name="eye" size={14} /> View
                </Link>
              )}
            </div>
          </td>
        </tr>)}</tbody>
      </table></div>}
      <Pagination page={page} count={total} pageSize={PAGE_SIZE} onPageChange={(n) => { if (!busy) setPage(n) }} />
    </div>
  </section>
}
