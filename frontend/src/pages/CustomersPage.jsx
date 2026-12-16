import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import api, { apiErrorMessage } from '../api/client'
import { exportCustomerOutstandingXlsx, exportCustomersXlsx, fetchCustomers } from '../api/customers'
import StatusMessage from '../components/StatusMessage'
import { useToast } from '../components/Toast'
import { EmptyState, Field, Icon, PageHeader, Pagination, Spinner, StatusBadge, useConfirm } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { usePagedList } from '../hooks/usePagedList'
import { mapFieldErrors } from '../utils/formErrors'
import {
  contactPhone, gstin as gstinRule, gstinMatchesState, keepSaved, maxDecimals, nonNegativeNumber,
  pincode as pincodeRule, required, stateCode as stateCodeRule, validateForm,
} from '../utils/validators'

const PAGE_SIZE = 25

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

const wholeNumber = (value) => (value === '' || value == null || /^\d+$/.test(String(value).trim()) ? null : 'Enter a whole number of days')

const emptyCustomer = {
  name: '', contact_info: '', customer_type: 'B2C',
  gst_registration_type: 'unregistered', gstin: '',
  billing_address: '', shipping_address: '',
  state: '', state_code: '', pincode: '',
  credit_limit: '0', credit_days: '0', is_regular: false,
}

// Values already saved on the customer pass unchanged, so legacy records
// (landline numbers, older GSTINs) stay editable; new or changed values are
// checked in full.
function customerRules(saved = {}) {
  const sameGstinAndState = (values) => String(values.gstin || '').toUpperCase() === String(saved.gstin || '').toUpperCase()
    && String(values.state_code || '') === String(saved.state_code || '')
  return {
    name: [required],
    contact_info: [keepSaved(saved.contact_info, contactPhone)],
    gstin: [keepSaved(saved.gstin, gstinRule)],
    state_code: [keepSaved(saved.state_code, stateCodeRule), (value, values) => (saved.gstin && sameGstinAndState(values) ? null : gstinMatchesState(values.gstin, value))],
    pincode: [keepSaved(saved.pincode, pincodeRule)],
    credit_limit: [nonNegativeNumber, maxDecimals(2)],
    credit_days: [nonNegativeNumber, wholeNumber],
  }
}
// Order the form fields appear in: the first invalid one receives focus.
const FIELD_ORDER = ['name', 'contact_info', 'gstin', 'state_code', 'pincode', 'credit_limit', 'credit_days']

export default function CustomersPage() {
  const { user } = useAuth()
  const toast = useToast()
  const confirm = useConfirm()
  const isAdmin = user?.role === 'admin'
  const [searchInput, setSearchInput] = useState('')
  const [activeFilter, setActiveFilter] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)
  const [actionError, setActionError] = useState('')
  const [exporting, setExporting] = useState('')
  const setPageRef = useRef(null)

  // Friendly error text; a page past the end (after an archive or filter
  // change shrinks the list) falls back to page 1.
  const load = ({ page, ...filters }) => fetchCustomers({ page, ...filters }).catch((err) => {
    if (err?.response?.status === 404 && page > 1) {
      setPageRef.current?.(1)
      return fetchCustomers({ page: 1, ...filters })
    }
    throw new Error(apiErrorMessage(err))
  })
  const { rows: customers, count: total, page, setPage, loading: busy, error: loadError, reload } = usePagedList(load, { search, isActive: activeFilter })
  useEffect(() => { setPageRef.current = setPage })

  const [form, setForm] = useState(emptyCustomer)
  const [errors, setErrors] = useState({})
  const [sameAsBilling, setSameAsBilling] = useState(true)
  const [editing, setEditing] = useState(null)
  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const formContainerRef = useRef(null)
  const firstInputRef = useRef(null)
  const savedRef = useRef({})

  useEffect(() => {
    if (showForm) {
      formContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      const firstInput = firstInputRef.current || formContainerRef.current?.querySelector('input[name="name"]')
      firstInput?.focus()
    }
  }, [showForm])

  function beginCreate() {
    if (showForm && editing === null) {
      formContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      const firstInput = firstInputRef.current || formContainerRef.current?.querySelector('input[name="name"]')
      firstInput?.focus()
      return
    }
    setEditing(null)
    savedRef.current = {}
    setForm(emptyCustomer)
    setErrors({})
    setSameAsBilling(true)
    setShowForm(true)
  }

  function cancelForm() {
    setShowForm(false)
    setEditing(null)
    savedRef.current = {}
    setForm(emptyCustomer)
    setErrors({})
    setSameAsBilling(true)
  }

  function beginEdit(customer) {
    savedRef.current = customer
    setEditing(customer.id)
    setErrors({})
    setForm({
      name: customer.name || '', contact_info: customer.contact_info || '',
      customer_type: customer.customer_type || 'B2C',
      gst_registration_type: customer.gst_registration_type || 'unregistered',
      gstin: customer.gstin || '',
      billing_address: customer.billing_address || '', shipping_address: customer.shipping_address || '',
      state: customer.state || '', state_code: customer.state_code || '', pincode: customer.pincode || '',
      credit_limit: customer.credit_limit ?? '0', credit_days: customer.credit_days ?? '0',
      is_regular: Boolean(customer.is_regular),
    })
    setSameAsBilling(customer.shipping_address === customer.billing_address)
    setShowForm(true)
  }

  function change(event) {
    const { name, value, type, checked } = event.target
    const next = type === 'checkbox' ? checked : (name === 'gstin' ? value.toUpperCase() : value)
    setForm((current) => ({ ...current, [name]: next }))
    // An edited field stops showing its old error straight away.
    if (errors[name]) setErrors((current) => ({ ...current, [name]: undefined }))
  }

  function blurValidate(event) {
    const { name } = event.target
    const rules = customerRules(savedRef.current)
    if (!rules[name]) return
    setErrors((current) => ({ ...current, [name]: validateForm(form, { [name]: rules[name] })[name] }))
  }

  function changeBillingAddress(event) {
    const value = event.target.value
    setForm((current) => ({
      ...current,
      billing_address: value,
      shipping_address: sameAsBilling ? value : current.shipping_address,
    }))
  }

  async function save(event) {
    event.preventDefault()
    setActionError('')
    const found = validateForm(form, customerRules(savedRef.current))
    if (Object.keys(found).length > 0) {
      setErrors(found)
      toast.error('Please correct the highlighted fields.')
      const first = FIELD_ORDER.find((name) => found[name])
      formContainerRef.current?.querySelector(`[name="${first}"]`)?.focus()
      return
    }
    setErrors({})
    setSaving(true)
    const payload = {
      ...form,
      credit_limit: Number(form.credit_limit || 0),
      credit_days: Number(form.credit_days || 0),
      shipping_address: sameAsBilling ? form.billing_address : form.shipping_address,
    }
    try {
      if (editing) await api.patch(`/customers/${editing}/`, payload)
      else await api.post('/customers/', payload)
      toast.success(editing ? `${form.name} updated.` : `${form.name} added.`)
      cancelForm()
      reload()
    } catch (err) {
      const { fieldErrors, nonFieldError } = mapFieldErrors(err)
      setErrors(fieldErrors)
      if (Object.keys(fieldErrors).length > 0) toast.error('Please correct the highlighted fields.')
      else {
        const message = nonFieldError || apiErrorMessage(err)
        setActionError(message)
        toast.error(message)
      }
    } finally { setSaving(false) }
  }

  async function archive(customer) {
    const ok = await confirm({
      title: `Archive ${customer.name}?`,
      body: 'Their history is preserved. You can reactivate them later.',
      tone: 'danger',
      confirmLabel: 'Archive',
    })
    if (!ok) return
    setActionError('')
    try {
      await api.delete(`/customers/${customer.id}/`)
      toast.success(`${customer.name} archived.`)
      reload()
    } catch (err) {
      const message = apiErrorMessage(err)
      setActionError(message)
      toast.error(message)
    }
  }

  async function reactivate(customer) {
    setActionError('')
    try {
      await api.patch(`/customers/${customer.id}/`, { is_active: true })
      toast.success(`${customer.name} reactivated.`)
      reload()
    } catch (err) {
      const message = apiErrorMessage(err)
      setActionError(message)
      toast.error(message)
    }
  }

  const filtersActive = search || activeFilter

  async function handleExport(kind) {
    setExporting(kind); setActionError('')
    try {
      // Exports follow the filters currently applied to the list.
      const filters = { search, isActive: activeFilter }
      await (kind === 'outstanding' ? exportCustomerOutstandingXlsx(filters) : exportCustomersXlsx(filters))
      toast.success(kind === 'outstanding' ? 'Outstanding amounts exported to Excel.' : 'Customer details exported to Excel.')
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally {
      setExporting('')
    }
  }

  return <section className="page-section">
    <PageHeader
      eyebrow="Relationships / ledger"
      title="Customers"
      subtitle="Accounts, tax identity, credit terms, and authoritative outstanding balances."
      actions={isAdmin && <>
        <button type="button" className="btn btn-secondary" onClick={() => handleExport('details')} disabled={Boolean(exporting)} aria-busy={exporting === 'details' || undefined} aria-label="Export customer details to Excel">
          <Icon name="download" size={16} /> {exporting === 'details' ? 'Exporting...' : 'Export Excel'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => handleExport('outstanding')} disabled={Boolean(exporting)} aria-busy={exporting === 'outstanding' || undefined} aria-label="Export outstanding amounts to Excel">
          <Icon name="download" size={16} /> {exporting === 'outstanding' ? 'Exporting...' : 'Export outstanding'}
        </button>
        <button type="button" className="btn btn-primary" onClick={beginCreate}><Icon name="plus" size={16} /> Add customer</button>
      </>}
    />
    <StatusMessage>{loadError || actionError}</StatusMessage>

    {showForm && isAdmin && (
      <div ref={formContainerRef} className="customer-form-container">
        <form className="record-form" onSubmit={save} noValidate>
          <div className="form-heading"><div><p className="eyebrow">{editing ? 'Edit record' : 'New record'}</p><h2>{editing ? 'Update customer' : 'Add customer'}</h2></div><button type="button" className="btn btn-ghost btn-sm" onClick={cancelForm}><Icon name="x" size={14} /> Close</button></div>
          <p className="form-note"><span className="field-required" aria-hidden="true">*</span> Required fields</p>

          <p className="eyebrow">Basic</p>
          <div className="form-grid">
            <Field label="Customer name" required error={errors.name}>
              <input ref={firstInputRef} name="name" value={form.name} onChange={change} onBlur={blurValidate} placeholder="Sharma General Store" autoComplete="off" />
            </Field>
            <Field label="Phone" error={errors.contact_info} hint="10-digit mobile number">
              <input name="contact_info" type="tel" inputMode="tel" value={form.contact_info} onChange={change} onBlur={blurValidate} placeholder="9876543210" autoComplete="off" />
            </Field>
            <Field label="Customer type">
              <select name="customer_type" value={form.customer_type} onChange={change}><option value="B2C">B2C</option><option value="B2B">B2B</option></select>
            </Field>
            <label className="check-row check-field"><input type="checkbox" name="is_regular" checked={form.is_regular} onChange={change} /> Regular customer account</label>
          </div>

          <p className="eyebrow">GST</p>
          <div className="form-grid">
            <Field label="GST registration">
              <select name="gst_registration_type" value={form.gst_registration_type} onChange={change}><option value="unregistered">Unregistered</option><option value="registered">Registered</option></select>
            </Field>
            <Field label="GSTIN" error={errors.gstin} hint="15 characters">
              <input name="gstin" value={form.gstin} onChange={change} onBlur={blurValidate} placeholder="27AAPFU0939F1ZV" maxLength={15} autoCapitalize="characters" spellCheck={false} />
            </Field>
            <Field label="State">
              <input name="state" value={form.state} onChange={change} placeholder="Maharashtra" />
            </Field>
            <Field label="State code" error={errors.state_code} hint="2-digit GST code">
              <input name="state_code" value={form.state_code} onChange={change} onBlur={blurValidate} placeholder="27" inputMode="numeric" maxLength={2} />
            </Field>
          </div>

          <p className="eyebrow">Billing address</p>
          <div className="form-grid">
            <Field label="Address" className="span-full">
              <textarea name="billing_address" value={form.billing_address} onChange={changeBillingAddress} rows={2} placeholder="Shop 12, Market Road, Pune" />
            </Field>
            <Field label="Pincode" error={errors.pincode}>
              <input name="pincode" value={form.pincode} onChange={change} onBlur={blurValidate} placeholder="411001" inputMode="numeric" maxLength={6} />
            </Field>
          </div>

          <p className="eyebrow">Shipping address</p>
          <div className="form-grid">
            <label className="check-row span-full"><input type="checkbox" checked={sameAsBilling} onChange={(e) => {
              const nowSame = e.target.checked
              setSameAsBilling(nowSame)
              if (nowSame) setForm((current) => ({ ...current, shipping_address: current.billing_address }))
            }} /> Shipping address same as billing</label>
            {!sameAsBilling && <Field label="Shipping address" className="span-full">
              <textarea name="shipping_address" value={form.shipping_address} onChange={change} rows={2} placeholder="Godown 4, Industrial Area, Pune" />
            </Field>}
          </div>

          <p className="eyebrow">Credit</p>
          <div className="form-grid">
            <Field label="Credit limit" error={errors.credit_limit} hint="Amount in rupees; 0 means no limit">
              <input name="credit_limit" type="number" inputMode="decimal" min="0" step="0.01" value={form.credit_limit} onChange={change} onBlur={blurValidate} placeholder="50000" />
            </Field>
            <Field label="Credit days" error={errors.credit_days} hint="Days allowed to pay">
              <input name="credit_days" type="number" inputMode="numeric" min="0" step="1" value={form.credit_days} onChange={change} onBlur={blurValidate} placeholder="30" />
            </Field>
          </div>

          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={cancelForm}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined}><Icon name="save" size={16} /> {saving ? 'Saving...' : (editing ? 'Update customer' : 'Save customer')}</button>
          </div>
        </form>
      </div>)}

    <div className="table-frame">
      <div className="table-meta">
        {busy ? <Spinner size={14} label="Loading customers..." /> : <span>{`${total} customer${total === 1 ? '' : 's'}`}</span>}
      </div>
      <div className="party-filters" role="search" aria-label="Customer filters">
        <Field label="Search" className="party-filters-search">
          <input type="search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Name, phone, GSTIN" aria-label="Search customers" />
        </Field>
        <Field label="Status">
          <select value={activeFilter} onChange={(e) => setActiveFilter(e.target.value)} aria-label="Filter by status"><option value="">All</option><option value="true">Active</option><option value="false">Archived</option></select>
        </Field>
      </div>
      {busy ? null : customers.length === 0 ? (
        <EmptyState
          icon="users"
          title={filtersActive ? 'No customers match your filters.' : 'No customers yet.'}
          body={filtersActive ? 'Try a different search or status.' : (isAdmin ? 'Use Add customer to create the first account.' : undefined)}
        />
      ) : <div className="table-scroll"><table>
        <thead><tr><th>Customer</th><th>Phone</th><th>GSTIN</th><th>State</th><th className="num">Credit limit</th><th className="num">Outstanding</th><th>Status</th><th aria-label="Actions" /></tr></thead>
        <tbody>{customers.map((customer) => <tr key={customer.id} className={customer.is_active ? '' : 'archived-row'}>
          <td><strong><Link className="btn btn-link" to={`/customers/${customer.id}`}>{customer.name}</Link></strong><small>{customer.customer_type}{customer.is_regular ? ' · regular' : ''}</small></td>
          <td className="cell-nowrap">{customer.contact_info || '-'}</td>
          <td className="cell-mono">{customer.gstin || '-'}</td>
          <td>{customer.state || customer.state_code || '-'}</td>
          <td className="num stock-value">{Number(customer.credit_limit) > 0 ? money(customer.credit_limit) : '—'}</td>
          <td className="num"><strong className={Number(customer.outstanding_balance) > 0 ? 'balance due' : 'stock-value'}>{money(customer.outstanding_balance)}</strong></td>
          <td><StatusBadge status={customer.is_active ? 'ACTIVE' : 'ARCHIVED'} /></td>
          <td><div className="table-actions">
            <Link className="btn btn-ghost btn-sm" to={`/customers/${customer.id}`}><Icon name="eye" size={14} /> View</Link>
            {isAdmin && <button type="button" className="btn btn-ghost btn-sm" onClick={() => beginEdit(customer)}><Icon name="edit" size={14} /> Edit</button>}
            {isAdmin && (customer.is_active
              ? <button type="button" className="btn btn-ghost btn-sm is-danger" onClick={() => archive(customer)}><Icon name="trash" size={14} /> Archive</button>
              : <button type="button" className="btn btn-ghost btn-sm" onClick={() => reactivate(customer)}><Icon name="refresh" size={14} /> Reactivate</button>)}
          </div></td>
        </tr>)}</tbody>
      </table></div>}
      <Pagination page={page} count={total} pageSize={PAGE_SIZE} onPageChange={setPage} />
    </div>
  </section>
}
