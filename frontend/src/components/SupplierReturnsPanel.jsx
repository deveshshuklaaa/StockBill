import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../api/client'
import StatusMessage from './StatusMessage'
import { useToast } from './Toast'
import { Field, Icon } from './ui'
import { searchPurchaseProducts } from '../api/purchases'
import { mapFieldErrors } from '../utils/formErrors'
import { nonNegativeNumber, positiveNumber } from '../utils/validators'
import { createSupplierReturn, fetchSupplierReturns, receiveReplacement } from '../api/supplierReturns'
import { formatDate } from '../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }
function qty(value) { return Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 }) }

// 2026-09-12 -> 12-09-2026
function rows(data) { return Array.isArray(data) ? data : data?.results || [] }

/**
 * Damaged goods out of the Damaged / Quarantine warehouse back to this
 * supplier, and the 1:1 replacement receipts into Main. Admin-only writes;
 * the list is read-only for staff.
 */
export default function SupplierReturnsPanel({ supplierId, canEdit }) {
  const [returns, setReturns] = useState([])
  const [error, setError] = useState('')
  const toast = useToast()
  // Blocking errors: prominent toast first, inline message kept as a fallback.
  function showError(message) { setError(message); toast.error(message) }
  const [busy, setBusy] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const [search, setSearch] = useState('')
  const [results, setResults] = useState([])
  const [product, setProduct] = useState(null)
  const [form, setForm] = useState({ quantity: '', unit_cost: '', reference: '' })
  const [replacing, setReplacing] = useState(null) // { id, quantity, reference }

  async function load() {
    try {
      setReturns(await fetchSupplierReturns(supplierId))
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  useEffect(() => {
    let active = true
    fetchSupplierReturns(supplierId)
      .then((list) => { if (active) setReturns(list) })
      .catch(() => { if (active) setReturns([]) })
    return () => { active = false }
  }, [supplierId])

  useEffect(() => {
    const query = search.trim()
    if (!query || product) return undefined
    let cancelled = false
    const timer = setTimeout(() => {
      searchPurchaseProducts(query)
        .then(({ data }) => { if (!cancelled) setResults(rows(data).slice(0, 8)) })
        .catch(() => { if (!cancelled) setResults([]) })
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [search, product])

  async function submitReturn(event) {
    event.preventDefault()
    const errors = {}
    if (!product) errors.product = 'Choose the product being returned.'
    const qtyProblem = form.quantity === '' ? 'Enter the quantity returned.' : positiveNumber(form.quantity)
    if (qtyProblem) errors.quantity = qtyProblem
    const costProblem = nonNegativeNumber(form.unit_cost)
    if (costProblem) errors.unit_cost = costProblem
    setFieldErrors(errors)
    if (errors.product) { showError(errors.product); document.getElementById('return-product')?.focus(); return }
    if (errors.quantity || errors.unit_cost) { document.getElementById(errors.quantity ? 'return-quantity' : 'return-unit-cost')?.focus(); return }
    setBusy(true)
    setError('')
    try {
      const payload = { supplier: Number(supplierId), product: product.id, quantity: form.quantity, reference: form.reference.trim() }
      if (form.unit_cost) payload.unit_cost = form.unit_cost
      await createSupplierReturn(payload)
      setProduct(null)
      setSearch('')
      setForm({ quantity: '', unit_cost: '', reference: '' })
      await load()
      toast.success('Return to supplier recorded.')
    } catch (err) {
      const mapped = mapFieldErrors(err)
      if (Object.keys(mapped.fieldErrors).length) setFieldErrors(mapped.fieldErrors)
      showError(mapped.nonFieldError || apiErrorMessage(err, { action: 'recording supplier return' }))
    } finally {
      setBusy(false)
    }
  }

  async function submitReplacement() {
    if (positiveNumber(replacing.quantity) || replacing.quantity === '') { showError('Enter a replacement quantity greater than 0.'); return }
    setBusy(true)
    setError('')
    try {
      await receiveReplacement(replacing.id, { quantity: replacing.quantity, reference: replacing.reference.trim() })
      setReplacing(null)
      await load()
      toast.success('Replacement received into Main.')
    } catch (err) {
      showError(apiErrorMessage(err, { action: 'recording replacement' }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="record-form supplier-returns">
      <div className="form-heading"><div><p className="eyebrow">Damaged goods</p><h2>Returns for 1:1 replacement</h2></div></div>
      <p className="field-help mb-4">
        Goods leave the Damaged / Quarantine warehouse to this supplier; the replacement is received into Main. Each return is a debit on the supplier ledger and its replacement a credit of the same value, so a full 1:1 replacement nets to zero.
      </p>
      <StatusMessage>{error}</StatusMessage>

      {canEdit && (
        <form onSubmit={submitReturn} className="form-grid form-grid-2 mb-4" noValidate>
          <Field label="Product" required error={fieldErrors.product} className="returns-product-field">
            <input
              id="return-product"
              value={product ? product.name : search}
              onChange={(e) => { setProduct(null); setSearch(e.target.value); setFieldErrors((c) => ({ ...c, product: '' })) }}
              placeholder="Search product..."
              aria-label="Return product"
            />
          </Field>
          {!product && search && results.length > 0 && (
            <div className="suggestion-list form-span-all">
              {results.map((item) => (
                <button type="button" key={item.id} onClick={() => { setProduct(item); setResults([]) }}>
                  <strong>{item.name}</strong>
                  <span>{item.mrp != null ? `MRP ₹${Number(item.mrp).toFixed(2)}` : ''}</span>
                </button>
              ))}
            </div>
          )}
          <Field label="Quantity (pieces)" required error={fieldErrors.quantity}>
            <input id="return-quantity" type="number" min="0.001" step="any" value={form.quantity} onChange={(e) => { setForm({ ...form, quantity: e.target.value }); setFieldErrors((c) => ({ ...c, quantity: '' })) }} onBlur={() => setFieldErrors((c) => ({ ...c, quantity: form.quantity === '' ? '' : (positiveNumber(form.quantity) || '') }))} placeholder="e.g. 6" aria-label="Return quantity" />
          </Field>
          <Field label="Unit cost (₹)" hint="Optional. Defaults to the last purchase cost." error={fieldErrors.unit_cost}>
            <input id="return-unit-cost" type="number" min="0" step="0.01" value={form.unit_cost} onChange={(e) => setForm({ ...form, unit_cost: e.target.value })} placeholder="Last purchase cost" aria-label="Return unit cost" />
          </Field>
          <Field label="Reference" error={fieldErrors.reference}>
            <input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="Challan / note no." aria-label="Return reference" />
          </Field>
          <div className="form-actions form-span-all">
            <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined}><Icon name="check" /> Send back to supplier</button>
          </div>
        </form>
      )}

      {replacing && (
        <div className="form-grid form-grid-2 mb-4">
          <Field label="Replacement quantity" required>
            <input type="number" min="0.001" step="any" value={replacing.quantity} onChange={(e) => setReplacing({ ...replacing, quantity: e.target.value })} placeholder="e.g. 6" aria-label="Replacement quantity" />
          </Field>
          <Field label="Reference">
            <input value={replacing.reference} onChange={(e) => setReplacing({ ...replacing, reference: e.target.value })} placeholder="Challan / note no." aria-label="Replacement reference" />
          </Field>
          <div className="form-actions form-span-all">
            <button type="button" className="btn btn-ghost" onClick={() => setReplacing(null)}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={submitReplacement} disabled={busy} aria-busy={busy || undefined}>Receive into Main</button>
          </div>
        </div>
      )}

      <div className="table-scroll">
        <table className="data-table">
          <thead><tr><th>Return</th><th>Date</th><th>Product</th><th className="col-amount">Returned</th><th className="col-amount">Replaced</th><th className="col-amount">Pending</th><th className="col-amount">Value</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {returns.map((item) => (
              <tr key={item.id}>
                <td className="col-nowrap">{item.display_number}</td>
                <td className="col-nowrap">{formatDate(item.return_date)}</td>
                <td>{item.product_name}</td>
                <td className="col-amount">{qty(item.quantity)}</td>
                <td className="col-amount">{qty(item.replaced_quantity)}</td>
                <td className="col-amount">{qty(item.outstanding_quantity)}</td>
                <td className="col-amount">{money(item.value)}</td>
                <td>
                  {canEdit && Number(item.outstanding_quantity) > 0 && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setReplacing({ id: item.id, quantity: item.outstanding_quantity, reference: '' })}>Receive replacement</button>
                  )}
                </td>
              </tr>
            ))}
            {!returns.length && <tr><td colSpan={8} className="empty-state">No damaged-goods returns to this supplier.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}
