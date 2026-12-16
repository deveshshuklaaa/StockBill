import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import {
  archiveSupplier,
  deleteSupplierPricing,
  fetchSupplier,
  fetchSupplierPricing,
  fetchSupplierPurchases,
  reactivateSupplier,
  saveSupplierPricing,
  updateSupplier,
} from '../api/suppliers'
import StatusMessage from '../components/StatusMessage'
import SupplierReturnsPanel from '../components/SupplierReturnsPanel'
import { useToast } from '../components/Toast'
import { EmptyState, Field, Icon, Pagination, Spinner, StatusBadge } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useConfirm } from '../hooks/useConfirm'
import { mapFieldErrors } from '../utils/formErrors'
import { gstin as gstinRule, gstinMatchesState, maxDecimals, contactPhone, keepSaved, positiveNumber, required, stateCode as stateCodeRule, validateForm } from '../utils/validators'
import { formatDate } from '../utils/format'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// 2026-09-12 -> 12-09-2026
// A GSTIN already on file is not re-validated until the user changes it, so
// legacy records can still have their other details edited.
function supplierRules(savedGstin = '', savedContact = '') {
  return {
    name: [required],
    contact_info: [keepSaved(savedContact, contactPhone)],
    gstin: [(v) => (typeof v === 'string' && v.toUpperCase() === String(savedGstin || '').toUpperCase() ? null : gstinRule(typeof v === 'string' ? v.toUpperCase() : v))],
    state_code: [stateCodeRule, (v, values) => gstinMatchesState(values.gstin?.toUpperCase?.(), v)],
  }
}
const FIELD_ORDER = ['name', 'contact_info', 'gstin', 'state', 'state_code', 'address']
const RATE_RULES = [positiveNumber, maxDecimals(2)]
const PAGE_SIZE = 25

export default function SupplierDetailPage() {
  const { id } = useParams()
  const { user } = useAuth()
  const toast = useToast()
  const confirm = useConfirm()
  const isAdmin = user?.role === 'admin'

  const [supplier, setSupplier] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const [purchases, setPurchases] = useState([])
  const [purchasePage, setPurchasePage] = useState(1)
  const [purchaseTotal, setPurchaseTotal] = useState(0)
  const [purchasesBusy, setPurchasesBusy] = useState(true)
  const latestHistoryLoad = useRef(0)

  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({
    name: '', contact_info: '', gstin: '', address: '', state: '', state_code: '',
  })
  const [fieldErrors, setFieldErrors] = useState({})
  const [slabErrors, setSlabErrors] = useState({})

  // Supplier MRP Purchase Pricing state
  const [pricingData, setPricingData] = useState(null)
  const [pricingLoading, setPricingLoading] = useState(true)
  const [pricingDrafts, setPricingDrafts] = useState({})
  const [pricingSaving, setPricingSaving] = useState({})
  const [pricingError, setPricingError] = useState('')
  const [showAddCustomSlab, setShowAddCustomSlab] = useState(false)
  const [customMrp, setCustomMrp] = useState('')
  const [customRate, setCustomRate] = useState('')

  async function loadPricing() {
    setPricingLoading(true)
    try {
      const data = await fetchSupplierPricing(id)
      setPricingData(data)
      const drafts = {}
      ;(data?.pricing || []).forEach((p) => {
        drafts[Number(p.mrp).toFixed(2)] = String(p.rate_per_piece)
      })
      setPricingDrafts(drafts)
    } catch (err) {
      setPricingError(apiErrorMessage(err))
    } finally {
      setPricingLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    setSupplier(null); setError(''); setShowForm(false); setPurchasePage(1)
    fetchSupplier(id)
      .then((data) => {
        if (!cancelled) {
          setSupplier(data)
          loadPricing()
        }
      })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
    return () => { cancelled = true }
  }, [id])

  async function savePricingSlab(mrp, rateValue) {
    const mrpStr = Number(mrp).toFixed(2)
    const problem = rateValue === '' || rateValue == null ? 'Enter a rate' : (RATE_RULES.map((rule) => rule(rateValue)).find(Boolean) || '')
    if (problem || !(Number(rateValue) > 0)) {
      const message = `Please enter a valid rate greater than 0 for MRP ₹${mrpStr}.`
      setSlabErrors((prev) => ({ ...prev, [mrpStr]: problem || 'Must be greater than 0' }))
      setPricingError(message)
      return false
    }
    const rateNum = Number(rateValue)
    setSlabErrors((prev) => ({ ...prev, [mrpStr]: '' }))
    setPricingSaving((prev) => ({ ...prev, [mrpStr]: true }))
    setPricingError('')
    try {
      await saveSupplierPricing(id, {
        mrp: Number(mrp),
        rate_per_piece: rateNum,
      })
      toast.success(`Saved rate ₹${rateNum.toFixed(2)}/pc for MRP ₹${mrpStr}.`)
      await loadPricing()
      return true
    } catch (err) {
      const message = apiErrorMessage(err)
      setPricingError(message)
      toast.error(message)
      return false
    } finally {
      setPricingSaving((prev) => ({ ...prev, [mrpStr]: false }))
    }
  }

  async function removePricingSlab(pricingId, mrp) {
    const mrpStr = Number(mrp).toFixed(2)
    setPricingSaving((prev) => ({ ...prev, [mrpStr]: true }))
    setPricingError('')
    try {
      await deleteSupplierPricing(id, pricingId)
      toast.success(`Removed pricing for MRP ₹${mrpStr}.`)
      await loadPricing()
    } catch (err) {
      const message = apiErrorMessage(err)
      setPricingError(message)
      toast.error(message)
    } finally {
      setPricingSaving((prev) => ({ ...prev, [mrpStr]: false }))
    }
  }

  async function addCustomSlab(e) {
    e.preventDefault()
    if (!customMrp || Number(customMrp) <= 0) {
      setPricingError('Enter a valid MRP greater than 0.')
      return
    }
    if (!customRate || Number(customRate) <= 0) {
      setPricingError('Enter a valid purchase rate per piece greater than 0.')
      return
    }
    const saved = await savePricingSlab(customMrp, customRate)
    if (!saved) return
    setCustomMrp('')
    setCustomRate('')
    setShowAddCustomSlab(false)
  }

  // Purchase history is fetched server-scoped: ?supplier=<id> on the
  // existing purchase list endpoint, never filtered client-side.
  useEffect(() => {
    const requestId = ++latestHistoryLoad.current
    setPurchasesBusy(true)
    fetchSupplierPurchases({ supplier: id, page: purchasePage })
      .then((data) => {
        if (requestId !== latestHistoryLoad.current) return
        setPurchases(data.results || [])
        setPurchaseTotal(Number(data.count ?? 0))
      })
      .catch((err) => {
        if (requestId !== latestHistoryLoad.current) return
        if (err?.response?.status === 404 && purchasePage > 1) { setPurchasePage(1); return }
        // Purchase history is admin-only; staff still see supplier info.
        if (err?.response?.status === 403) return
        setError(apiErrorMessage(err))
      })
      .finally(() => {
        if (requestId === latestHistoryLoad.current) setPurchasesBusy(false)
      })
  }, [id, purchasePage])

  function openEditForm() {
    setForm({
      name: supplier.name || '',
      contact_info: supplier.contact_info || '',
      gstin: supplier.gstin || '',
      address: supplier.address || '',
      state: supplier.state || '',
      state_code: supplier.state_code || '',
    })
    setFieldErrors({})
    setShowForm(true)
  }

  function changeField(name, value) {
    setForm((current) => ({ ...current, [name]: value }))
    if (fieldErrors[name]) setFieldErrors((current) => ({ ...current, [name]: '' }))
  }

  function checkField(name) {
    const all = validateForm(form, supplierRules(supplier?.gstin, supplier?.contact_info))
    setFieldErrors((current) => {
      const next = { ...current, [name]: all[name] || '' }
      if (name === 'gstin' || name === 'state_code') next.state_code = all.state_code || ''
      return next
    })
  }

  async function submitUpdate(event) {
    event.preventDefault()
    const problems = validateForm(form, supplierRules(supplier?.gstin, supplier?.contact_info))
    setFieldErrors(problems)
    setError('')
    const firstInvalid = FIELD_ORDER.find((name) => problems[name])
    if (firstInvalid) { document.getElementById(`edit-supplier-${firstInvalid}`)?.focus(); return }
    setBusy(true)
    try {
      const updated = await updateSupplier(id, { ...form, name: form.name.trim(), gstin: form.gstin.trim().toUpperCase() })
      setSupplier(updated)
      setShowForm(false)
      toast.success('Supplier updated.')
    } catch (err) {
      const mapped = mapFieldErrors(err)
      setFieldErrors(mapped.fieldErrors)
      const message = mapped.nonFieldError || (Object.keys(mapped.fieldErrors).length ? '' : apiErrorMessage(err))
      setError(message)
      toast.error(message || 'Could not save the supplier. Check the highlighted fields.')
      const first = FIELD_ORDER.find((name) => mapped.fieldErrors[name])
      if (first) document.getElementById(`edit-supplier-${first}`)?.focus()
    } finally { setBusy(false) }
  }

  async function handleArchiveToggle() {
    const actionLabel = supplier.is_active ? 'archive' : 'reactivate'
    const ok = await confirm({
      title: `${supplier.is_active ? 'Archive' : 'Reactivate'} supplier?`,
      body: `Are you sure you want to ${actionLabel} ${supplier.name}?`,
      tone: supplier.is_active ? 'danger' : 'default',
      confirmLabel: supplier.is_active ? 'Archive' : 'Reactivate',
    })
    if (!ok) return
    setBusy(true); setError('')
    try {
      const updated = supplier.is_active
        ? await archiveSupplier(id)
        : await reactivateSupplier(id)
      setSupplier(updated)
      toast.success(supplier.is_active ? 'Supplier archived.' : 'Supplier reactivated.')
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally { setBusy(false) }
  }

  if (error && !supplier) return <section className="page-section"><StatusMessage>{error}</StatusMessage><Link className="btn btn-ghost" to="/suppliers"><Icon name="arrow-left" /> Back to suppliers</Link></section>
  if (!supplier) return <section className="page-section"><div className="empty-state"><Spinner label="Loading supplier..." /></div></section>

  return <section className="page-section invoice-detail-page">
    <div className="detail-toolbar">
      <Link className="btn btn-ghost" to="/suppliers"><Icon name="arrow-left" /> Suppliers</Link>
      <div className="detail-actions">
        <Link className="btn btn-secondary" to={`/suppliers/${id}/ledger`}><Icon name="receipt" /> Ledger &amp; payments</Link>
        {isAdmin && supplier.is_active && !showForm && (
          <button type="button" className="btn btn-secondary" onClick={openEditForm} disabled={busy}><Icon name="edit" /> Edit supplier</button>
        )}
        {isAdmin && (
          <button type="button" className={`btn ${supplier.is_active ? 'btn-danger' : 'btn-primary'}`} onClick={handleArchiveToggle} disabled={busy}>
            {supplier.is_active ? 'Archive supplier' : 'Reactivate supplier'}
          </button>
        )}
      </div>
    </div>

    <StatusMessage>{error}</StatusMessage>

    {showForm && (
      <form className="record-form" onSubmit={submitUpdate} noValidate>
        <div className="form-heading">
          <div>
            <p className="eyebrow">Supplier Master</p>
            <h2>Edit {supplier.name}</h2>
          </div>
        </div>
        <div className="form-grid form-grid-3">
          <Field label="Supplier name" required error={fieldErrors.name}>
            <input id="edit-supplier-name" value={form.name} onChange={(e) => changeField('name', e.target.value)} onBlur={() => checkField('name')} placeholder="e.g. Alpha Traders Pvt. Ltd." />
          </Field>
          <Field label="Contact info" error={fieldErrors.contact_info} hint="10-digit mobile number">
            <input id="edit-supplier-contact_info" type="tel" value={form.contact_info} onChange={(e) => changeField('contact_info', e.target.value)} onBlur={() => checkField('contact_info')} placeholder="9876543210" />
          </Field>
          <Field label="GSTIN" error={fieldErrors.gstin} hint="Optional. 15 characters">
            <input id="edit-supplier-gstin" value={form.gstin} onChange={(e) => changeField('gstin', e.target.value.toUpperCase())} onBlur={() => checkField('gstin')} placeholder="27AAPFU0939F1ZV" maxLength={15} />
          </Field>
          <Field label="State" error={fieldErrors.state}>
            <input id="edit-supplier-state" value={form.state} onChange={(e) => changeField('state', e.target.value)} placeholder="e.g. Maharashtra" />
          </Field>
          <Field label="State code" error={fieldErrors.state_code} hint="Two-digit GST code">
            <input id="edit-supplier-state_code" value={form.state_code} onChange={(e) => changeField('state_code', e.target.value)} onBlur={() => checkField('state_code')} placeholder="2-digit code, e.g. 27" maxLength={2} inputMode="numeric" />
          </Field>
          <Field label="Address" error={fieldErrors.address} className="form-span-all">
            <textarea id="edit-supplier-address" rows={2} value={form.address} onChange={(e) => changeField('address', e.target.value)} placeholder="Registered business address" />
          </Field>
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setShowForm(false)} disabled={busy}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined}><Icon name="save" /> {busy ? 'Saving...' : 'Save changes'}</button>
        </div>
      </form>
    )}

    <div className="supplier-card">
      <div className="supplier-card-head">
        <div>
          <div className="supplier-title-row">
            <h1>{supplier.name}</h1>
            <StatusBadge status={supplier.is_active ? 'ACTIVE' : 'ARCHIVED'} />
          </div>
          <p className="field-help">
            {supplier.state ? `${supplier.state}${supplier.state_code ? ` (Code: ${supplier.state_code})` : ''}` : 'No state specified'}
          </p>
        </div>
      </div>

      <div className="supplier-meta-grid">
        <div>
          <span>GSTIN</span>
          <strong>{supplier.gstin ? <code>{supplier.gstin}</code> : 'Unregistered'}</strong>
        </div>
        <div>
          <span>Contact</span>
          <strong>{supplier.contact_info || '—'}</strong>
        </div>
        <div>
          <span>Total purchases</span>
          <strong>{purchaseTotal}</strong>
        </div>
        <div>
          <span>Registered address</span>
          <strong className="address-cell">{supplier.address || '—'}</strong>
        </div>
      </div>

      {/* Supplier Purchase Pricing Section (MRP-based) */}
      <div className="supplier-pricing-section" id="supplier-pricing">
        <div className="supplier-section-head">
          <div>
            <p className="eyebrow">Purchase Rates</p>
            <h2>Supplier MRP Pricing</h2>
          </div>
          {isAdmin && supplier.is_active && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowAddCustomSlab((prev) => !prev)}
              id="btn-toggle-add-pricing"
            >
              {showAddCustomSlab ? 'Cancel' : <><Icon name="plus" size={14} /> Add Custom MRP</>}
            </button>
          )}
        </div>

        <p className="field-help mb-4">
          Configure default purchase rates per piece by MRP slab. <strong>Rate is per piece/base unit.</strong> Products sharing the same MRP automatically receive that rate on purchase entry.
        </p>

        <StatusMessage>{pricingError}</StatusMessage>

        {/* Custom MRP Slab Form (Admin only) */}
        {showAddCustomSlab && isAdmin && supplier.is_active && (
          <form onSubmit={addCustomSlab} className="slab-form" noValidate>
            <Field label="MRP (₹)" required>
              <input
                type="number"
                step="0.01"
                min="0.01"
                placeholder="e.g. 5.00"
                value={customMrp}
                onChange={(e) => setCustomMrp(e.target.value)}
                aria-label="Custom MRP"
              />
            </Field>
            <Field label="Rate / Piece (₹)" required>
              <input
                type="number"
                step="0.01"
                min="0.01"
                placeholder="e.g. 3.20"
                value={customRate}
                onChange={(e) => setCustomRate(e.target.value)}
                aria-label="Custom rate per piece"
              />
            </Field>
            <button type="submit" className="btn btn-primary" id="btn-save-custom-slab">
              <Icon name="plus" /> Add Slab
            </button>
          </form>
        )}

        {/* Pricing Table */}
        {pricingLoading ? (
          <div className="empty-state"><Spinner label="Loading supplier rates..." /></div>
        ) : !pricingData ? null : (() => {
          const configuredMap = new Map()
          ;(pricingData.pricing || []).forEach((p) => {
            configuredMap.set(Number(p.mrp).toFixed(2), p)
          })

          const allMrpSet = new Set(
            (pricingData.available_mrps || []).map((m) => Number(m).toFixed(2))
          )
          ;(pricingData.pricing || []).forEach((p) => {
            allMrpSet.add(Number(p.mrp).toFixed(2))
          })

          const sortedMrps = Array.from(allMrpSet).sort((a, b) => Number(a) - Number(b))

          if (sortedMrps.length === 0) {
            return <EmptyState icon="box" title="No active MRP slabs found in catalogue." />
          }

          return (
            <div className="table-scroll slab-table">
              <table>
                <thead>
                  <tr>
                    <th>MRP</th>
                    <th>Rate / Piece (₹)</th>
                    <th>Status</th>
                    {isAdmin && <th className="col-amount">Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {sortedMrps.map((mrpStr) => {
                    const existing = configuredMap.get(mrpStr)
                    const draftRate =
                      pricingDrafts[mrpStr] !== undefined
                        ? pricingDrafts[mrpStr]
                        : existing?.rate_per_piece || ''
                    const isSaving = Boolean(pricingSaving[mrpStr])
                    const isConfigured = Boolean(existing && existing.is_active)

                    return (
                      <tr key={mrpStr}>
                        <td>
                          <strong>₹{Number(mrpStr).toFixed(2)}</strong>
                        </td>
                        <td>
                          {isAdmin && supplier.is_active ? (
                            <div className="slab-rate-cell">
                              <span>₹</span>
                              <input
                                type="number"
                                step="0.01"
                                min="0.01"
                                value={draftRate}
                                onChange={(e) => {
                                  setPricingDrafts((prev) => ({ ...prev, [mrpStr]: e.target.value }))
                                  if (slabErrors[mrpStr]) setSlabErrors((prev) => ({ ...prev, [mrpStr]: '' }))
                                }}
                                placeholder="e.g. 3.20"
                                aria-label={`Rate for MRP ₹${mrpStr}`}
                                aria-invalid={slabErrors[mrpStr] ? 'true' : undefined}
                              />
                              <span className="text-muted">/ pc</span>
                            </div>
                          ) : (
                            <span>
                              {isConfigured ? (
                                <strong>₹{Number(existing.rate_per_piece).toFixed(2)} / pc</strong>
                              ) : (
                                <span className="text-muted">Not configured</span>
                              )}
                            </span>
                          )}
                          {slabErrors[mrpStr] && <span className="field-error" role="alert">{slabErrors[mrpStr]}</span>}
                        </td>
                        <td>
                          {isConfigured ? (
                            <StatusBadge status="ACTIVE" label="Configured" />
                          ) : existing && !existing.is_active ? (
                            <StatusBadge status="INACTIVE" label="Inactive" />
                          ) : (
                            <StatusBadge status="DRAFT" label="Not Set" />
                          )}
                        </td>
                        {isAdmin && (
                          <td className="col-amount">
                            <div className="row-actions slab-actions">
                              {supplier.is_active && (
                                <button
                                  type="button"
                                  className="btn btn-link btn-sm"
                                  disabled={isSaving}
                                  onClick={() => savePricingSlab(mrpStr, draftRate)}
                                  id={`btn-save-pricing-${mrpStr}`}
                                >
                                  {isSaving ? 'Saving...' : existing ? 'Update' : 'Save'}
                                </button>
                              )}
                              {supplier.is_active && existing && (
                                <button
                                  type="button"
                                  className="btn btn-link btn-sm btn-link-danger"
                                  disabled={isSaving}
                                  onClick={() => removePricingSlab(existing.id, mrpStr)}
                                  id={`btn-remove-pricing-${mrpStr}`}
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )
        })()}
      </div>

      <p className="eyebrow supplier-history-title">Purchase history</p>
      {!isAdmin ? <EmptyState icon="file" title="Purchase history is available to administrators." />
        : purchasesBusy ? <div className="empty-state"><Spinner label="Loading purchases..." /></div>
          : purchases.length === 0 ? <EmptyState icon="truck" title="No purchases from this supplier yet." />
            : <div className="table-scroll"><table>
              <thead><tr><th>Purchase</th><th>Bill no</th><th>Date</th><th>Warehouse</th><th className="col-amount">Total</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{purchases.map((purchase) => <tr key={purchase.id} className={purchase.state === 'CANCELLED' ? 'archived-row' : ''}>
                <td className="col-nowrap"><strong>{purchase.purchase_number || `Draft #${purchase.id}`}</strong></td>
                <td><code>{purchase.supplier_invoice_no || '-'}</code></td>
                <td className="col-nowrap">{formatDate(purchase.invoice_date)}</td>
                <td>{purchase.warehouse_name}</td>
                <td className="col-amount"><strong>{money(purchase.total_amount)}</strong></td>
                <td><StatusBadge status={purchase.state} /></td>
                <td><Link className="btn btn-link btn-sm" to={`/purchases/${purchase.id}`}><Icon name="eye" size={14} /> View Purchase</Link></td>
              </tr>)}</tbody>
            </table></div>}
      {isAdmin && purchases.length > 0 && <Pagination page={purchasePage} count={purchaseTotal} pageSize={PAGE_SIZE} onPageChange={(n) => { if (!purchasesBusy) setPurchasePage(n) }} />}

      <div className="detail-total">
        <span>Purchase history is immutable — supplier master edits never change posted documents.</span>
      </div>
    </div>
    <SupplierReturnsPanel supplierId={id} canEdit={isAdmin} />
  </section>
}
