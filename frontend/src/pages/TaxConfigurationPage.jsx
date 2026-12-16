import { useEffect, useRef, useState } from 'react'
import { apiErrorMessage } from '../api/client'
import { createTaxRate, fetchTaxRates, updateTaxRate } from '../api/settings'
import StatusMessage from '../components/StatusMessage'
import { useToast } from '../components/Toast'
import { EmptyState, Field, Icon, PageHeader, Spinner, StatusBadge } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { mapFieldErrors } from '../utils/formErrors'
import { maxDecimals, nonNegativeNumber, required, validateForm } from '../utils/validators'

const EMPTY_FORM = { name: '', rate: '', is_active: true }

const maxPercent = (value) => (value !== '' && value != null && Number(value) > 100 ? 'Rate cannot be more than 100%' : null)

const RULES = {
  name: [required],
  rate: [required, nonNegativeNumber, maxPercent, maxDecimals(2)],
}

export default function TaxConfigurationPage() {
  const { user } = useAuth()
  const toast = useToast()
  const isAdmin = user?.role === 'admin'
  const [taxRates, setTaxRates] = useState([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [formData, setFormData] = useState(EMPTY_FORM)
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const formRef = useRef(null)

  async function loadTaxRates() {
    setBusy(true); setError('')
    try {
      const data = await fetchTaxRates()
      setTaxRates(data)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    loadTaxRates()
  }, [])

  useEffect(() => {
    if (showForm) formRef.current?.querySelector('input[name="name"]')?.focus()
  }, [showForm, editingId])

  function handleEdit(rate) {
    setEditingId(rate.id)
    setFormData({ name: rate.name, rate: rate.rate, is_active: rate.is_active })
    setErrors({})
    setShowForm(true)
    setError('')
  }

  function handleCancel() {
    setShowForm(false)
    setEditingId(null)
    setFormData(EMPTY_FORM)
    setErrors({})
    setError('')
  }

  function setField(name, value) {
    setFormData((prev) => ({ ...prev, [name]: value }))
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: undefined }))
  }

  function handleBlur(event) {
    const { name } = event.target
    if (!RULES[name]) return
    setErrors((prev) => ({ ...prev, [name]: validateForm(formData, { [name]: RULES[name] })[name] }))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    const found = validateForm(formData, RULES)
    if (Object.keys(found).length > 0) {
      setErrors(found)
      toast.error('Please correct the highlighted fields.')
      formRef.current?.querySelector(`[name="${found.name ? 'name' : 'rate'}"]`)?.focus()
      return
    }
    setErrors({})
    setSaving(true)
    try {
      if (editingId) {
        await updateTaxRate(editingId, formData)
        toast.success('Tax rate updated successfully.')
      } else {
        await createTaxRate(formData)
        toast.success('Tax rate created successfully.')
      }
      await loadTaxRates()
      handleCancel()
    } catch (err) {
      const { fieldErrors, nonFieldError } = mapFieldErrors(err)
      setErrors(fieldErrors)
      if (Object.keys(fieldErrors).length > 0) toast.error('Please correct the highlighted fields.')
      else {
        const message = nonFieldError || apiErrorMessage(err, { action: editingId ? 'updating tax rate' : 'creating tax rate' })
        setError(message)
        toast.error(message)
      }
    } finally {
      setSaving(false)
    }
  }

  if (!isAdmin) {
    return <section className="page-section">
      <StatusMessage>You do not have permission to manage tax configuration.</StatusMessage>
    </section>
  }

  return <section className="page-section">
    <PageHeader
      eyebrow="Settings / GST configuration"
      title="Tax Rates"
      subtitle="Manage GST tax rates applied to products and invoices."
      actions={!showForm && <button type="button" className="btn btn-primary" onClick={() => setShowForm(true)}><Icon name="plus" size={16} /> Add Tax Rate</button>}
    />
    <StatusMessage>{error}</StatusMessage>

    {showForm && (
      <form className="record-form tax-form" onSubmit={handleSubmit} ref={formRef} noValidate>
        <div className="form-heading">
          <div>
            <p className="eyebrow">Tax Configuration</p>
            <h2>{editingId ? 'Edit Tax Rate' : 'New Tax Rate'}</h2>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={handleCancel}><Icon name="x" size={14} /> Close</button>
        </div>
        <p className="form-note"><span className="field-required" aria-hidden="true">*</span> Required fields</p>
        <div className="form-grid">
          <Field label="Name" required error={errors.name}>
            <input type="text" name="name" value={formData.name} onChange={(e) => setField('name', e.target.value)} onBlur={handleBlur} placeholder="e.g. GST 18%" />
          </Field>
          <Field label="Rate (%)" required error={errors.rate} hint="0 to 100, up to 2 decimals">
            <input type="number" name="rate" inputMode="decimal" step="0.01" min="0" max="100" value={formData.rate} onChange={(e) => setField('rate', e.target.value)} onBlur={handleBlur} placeholder="e.g. 18.00" />
          </Field>
          <label className="check-row check-field"><input type="checkbox" checked={formData.is_active} onChange={(e) => setField('is_active', e.target.checked)} /> Active</label>
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" onClick={handleCancel}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined}>
            <Icon name="save" size={16} /> {saving ? 'Saving...' : editingId ? 'Update' : 'Create'}
          </button>
        </div>
      </form>
    )}

    <div className="table-frame">
      <div className="table-meta">
        {busy ? <Spinner size={14} label="Loading tax rates..." /> : <span>{`${taxRates.length} tax rate${taxRates.length === 1 ? '' : 's'}`}</span>}
      </div>
      {busy ? null : taxRates.length === 0 ? (
        <EmptyState
          icon="receipt"
          title="No tax rates configured yet."
          body="Use Add Tax Rate for the GST slabs you sell under, for example 5%, 12% or 18%."
        />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th className="num">Rate (%)</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {taxRates.map((rate) => (
                <tr key={rate.id} className={!rate.is_active ? 'archived-row' : ''}>
                  <td><strong>{rate.name}</strong></td>
                  <td className="num">{Number(rate.rate).toFixed(2)}</td>
                  <td><StatusBadge status={rate.is_active ? 'ACTIVE' : 'INACTIVE'} /></td>
                  <td>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => handleEdit(rate)}><Icon name="edit" size={14} /> Edit</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  </section>
}
