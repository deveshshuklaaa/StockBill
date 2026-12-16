import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchSuppliers, createSupplier, updateSupplier } from '../api/suppliers'
import StatusMessage from '../components/StatusMessage'
import { useToast } from '../components/Toast'
import { EmptyState, Field, Icon, PageHeader, Pagination, Spinner, StatusBadge } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { mapFieldErrors } from '../utils/formErrors'
import { gstin as gstinRule, gstinMatchesState, contactPhone, keepSaved, required, stateCode as stateCodeRule, validateForm } from '../utils/validators'

const PAGE_SIZE = 25

function rows(data) { return Array.isArray(data) ? data : data?.results || [] }

const emptySupplier = {
  name: '', contact_info: '', gstin: '',
  address: '', state: '', state_code: '',
}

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

// Field order matters: the first failing field gets focus.
const FIELD_ORDER = ['name', 'contact_info', 'gstin', 'state', 'state_code', 'address']

export default function SuppliersPage() {
  const { user } = useAuth()
  const toast = useToast()
  const isAdmin = user?.role === 'admin'
  const [suppliers, setSuppliers] = useState([])
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)
  const [activeFilter, setActiveFilter] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const latestLoad = useRef(0)

  const [form, setForm] = useState(emptySupplier)
  const [fieldErrors, setFieldErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [editing, setEditing] = useState(null)
  const [savedGstin, setSavedGstin] = useState('')
  const [savedContact, setSavedContact] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const requestId = ++latestLoad.current
    setBusy(true); setError('')
    fetchSuppliers({ page, search, isActive: activeFilter })
      .then((data) => {
        if (requestId !== latestLoad.current) return
        setSuppliers(rows(data))
        setTotal(Number(data.count ?? 0))
      })
      .catch((err) => {
        if (requestId !== latestLoad.current) return
        if (err?.response?.status === 404 && page > 1) { setPage(1); return }
        setError(apiErrorMessage(err))
      })
      .finally(() => { if (requestId === latestLoad.current) setBusy(false) })
  }, [page, search, activeFilter])

  async function reload() {
    try {
      const data = await fetchSuppliers({ page, search, isActive: activeFilter })
      setSuppliers(rows(data))
      setTotal(Number(data.count ?? 0))
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  function beginCreate() { setEditing(null); setSavedGstin(''); setSavedContact(''); setForm(emptySupplier); setFieldErrors({}); setFormError(''); setShowForm(true) }
  function beginEdit(supplier) {
    setEditing(supplier.id)
    setSavedGstin(supplier.gstin || ''); setSavedContact(supplier.contact_info || '')
    setForm({
      name: supplier.name || '',
      contact_info: supplier.contact_info || '',
      gstin: supplier.gstin || '',
      address: supplier.address || '',
      state: supplier.state || '',
      state_code: supplier.state_code || '',
    })
    setFieldErrors({})
    setFormError('')
    setShowForm(true)
  }

  function change(event) {
    const { name, value } = event.target
    setForm((current) => ({ ...current, [name]: value }))
    if (fieldErrors[name]) setFieldErrors((current) => ({ ...current, [name]: '' }))
  }

  // Blur validation for one field; gstin/state_code re-check each other.
  function checkField(event) {
    const { name } = event.target
    const all = validateForm(form, supplierRules(savedGstin, savedContact))
    setFieldErrors((current) => {
      const next = { ...current, [name]: all[name] || '' }
      if (name === 'gstin' || name === 'state_code') next.state_code = all.state_code || ''
      return next
    })
  }

  async function save(event) {
    event.preventDefault()
    const problems = validateForm(form, supplierRules(savedGstin, savedContact))
    setFieldErrors(problems)
    setFormError('')
    const firstInvalid = FIELD_ORDER.find((name) => problems[name])
    if (firstInvalid) {
      document.getElementById(`supplier-${firstInvalid}`)?.focus()
      return
    }
    setSaving(true)
    const payload = { ...form, gstin: form.gstin.trim().toUpperCase(), name: form.name.trim() }
    try {
      if (editing) await updateSupplier(editing, payload)
      else await createSupplier(payload)
      setShowForm(false)
      toast.success(editing ? 'Supplier updated.' : 'Supplier added.')
      await reload()
    } catch (err) {
      const mapped = mapFieldErrors(err)
      setFieldErrors(mapped.fieldErrors)
      setFormError(mapped.nonFieldError || (Object.keys(mapped.fieldErrors).length ? '' : apiErrorMessage(err)))
      toast.error(mapped.nonFieldError || 'Could not save the supplier. Check the highlighted fields.')
      const first = FIELD_ORDER.find((name) => mapped.fieldErrors[name])
      if (first) document.getElementById(`supplier-${first}`)?.focus()
    } finally { setSaving(false) }
  }

  const filtersActive = search || activeFilter

  return <section className="page-section">
    <PageHeader
      eyebrow="Purchasing / master data"
      title="Suppliers"
      subtitle="Vendor master data feeding the purchase workflow. Open a supplier for its ledger: payments, advances and the balance payable."
      actions={isAdmin && <button type="button" className="btn btn-primary" onClick={beginCreate}><Icon name="plus" /> Add supplier</button>}
    />
    <StatusMessage>{error}</StatusMessage>

    {showForm && isAdmin && <form className="record-form" onSubmit={save} noValidate>
      <div className="form-heading"><div><p className="eyebrow">{editing ? 'Edit record' : 'New record'}</p><h2>{editing ? 'Update supplier' : 'Add supplier'}</h2></div><button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowForm(false)}>Close</button></div>
      <StatusMessage>{formError}</StatusMessage>

      <div className="form-grid form-grid-3">
        <Field label="Supplier name" required error={fieldErrors.name}>
          <input id="supplier-name" name="name" value={form.name} onChange={change} onBlur={checkField} placeholder="e.g. Alpha Traders Pvt. Ltd." autoComplete="off" />
        </Field>
        <Field label="Phone / contact" error={fieldErrors.contact_info} hint="10-digit mobile number">
          <input id="supplier-contact_info" name="contact_info" type="tel" value={form.contact_info} onChange={change} onBlur={checkField} placeholder="9876543210" />
        </Field>
        <Field label="GSTIN" error={fieldErrors.gstin} hint="Optional. 15 characters">
          <input id="supplier-gstin" name="gstin" value={form.gstin} onChange={change} onBlur={checkField} placeholder="27AAPFU0939F1ZV" maxLength={15} autoCapitalize="characters" />
        </Field>
        <Field label="State" error={fieldErrors.state}>
          <input id="supplier-state" name="state" value={form.state} onChange={change} placeholder="e.g. Maharashtra" />
        </Field>
        <Field label="State code" error={fieldErrors.state_code} hint="Two-digit GST code">
          <input id="supplier-state_code" name="state_code" value={form.state_code} onChange={change} onBlur={checkField} placeholder="e.g. 27" maxLength={2} inputMode="numeric" />
        </Field>
        <Field label="Address" error={fieldErrors.address} className="form-span-all">
          <textarea id="supplier-address" name="address" value={form.address} onChange={change} rows={2} placeholder="Shop / street, city, pincode" />
        </Field>
      </div>

      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => setShowForm(false)}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined}><Icon name="save" /> {saving ? 'Saving...' : (editing ? 'Update supplier' : 'Save supplier')}</button>
      </div>
    </form>}

    <div className="table-frame">
      <div className="list-toolbar">
        <div className="list-filters">
          <label className="filter-field">Search<input type="search" value={searchInput} onChange={(e) => { setSearchInput(e.target.value); setPage(1) }} placeholder="Name, GSTIN, phone" aria-label="Search suppliers" /></label>
          <label className="filter-field">Status<select value={activeFilter} onChange={(e) => { setActiveFilter(e.target.value); setPage(1) }} aria-label="Filter by status"><option value="">All</option><option value="true">Active</option><option value="false">Archived</option></select></label>
        </div>
        <div className="list-summary"><span>{busy ? 'Loading suppliers...' : `${total} supplier${total === 1 ? '' : 's'}`}</span></div>
      </div>
      {busy ? <div className="empty-state"><Spinner label="Loading suppliers..." /></div> : suppliers.length === 0 ? (
        <EmptyState
          icon="truck"
          title={filtersActive ? 'No suppliers match your filters.' : 'No suppliers yet.'}
          action={!filtersActive && isAdmin && <button type="button" className="btn btn-primary btn-sm" onClick={beginCreate}><Icon name="plus" /> Add supplier</button>}
        />
      ) : <div className="table-scroll"><table>
        <thead><tr><th>Supplier</th><th>Phone</th><th>GSTIN</th><th>State</th><th>Address</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{suppliers.map((supplier) => <tr key={supplier.id} className={supplier.is_active ? '' : 'archived-row'}>
          <td className="col-customer"><strong><Link className="btn btn-link btn-sm" to={`/suppliers/${supplier.id}`}>{supplier.name}</Link></strong></td>
          <td className="col-nowrap">{supplier.contact_info || '-'}</td>
          <td className="col-nowrap">{supplier.gstin || '-'}</td>
          <td>{supplier.state || supplier.state_code || '-'}</td>
          <td className="address-cell">{supplier.address || '-'}</td>
          <td><StatusBadge status={supplier.is_active ? 'ACTIVE' : 'ARCHIVED'} /></td>
          <td><div className="row-actions">
            <Link className="btn btn-link btn-sm" to={`/suppliers/${supplier.id}`}><Icon name="eye" size={14} /> View</Link>
            {isAdmin && <button type="button" className="btn btn-link btn-sm" onClick={() => beginEdit(supplier)}><Icon name="edit" size={14} /> Edit</button>}
          </div></td>
        </tr>)}</tbody>
      </table></div>}
      <Pagination page={page} count={total} pageSize={PAGE_SIZE} onPageChange={(n) => { if (!busy) setPage(n) }} />
    </div>
  </section>
}
