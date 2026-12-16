import { useCallback, useEffect, useRef, useState } from 'react'
import { apiErrorMessage } from '../api/client'
import { fetchBusinessProfile, updateBusinessProfile } from '../api/settings'
import LogoSettings from '../components/LogoSettings'
import StatusMessage from '../components/StatusMessage'
import { useToast } from '../components/Toast'
import { EmptyState, Field, Icon, PageHeader, Spinner } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { mapFieldErrors } from '../utils/formErrors'
import { gstin, gstinMatchesState, keepSaved, required, stateCode, validateForm } from '../utils/validators'

const EMPTY_PROFILE = {
  business_name: '',
  trade_name: '',
  gstin: '',
  registered_address: '',
  state: '',
  state_code: '',
  contact_details: '',
  round_off_invoice_total: true,
  show_stockbill_credit: false,
}

// Field order is also the focus order when a submit is blocked.
// A GSTIN/state code already saved passes unchanged, so an older profile
// stays editable; a new or changed value is checked in full.
function profileRules(saved = {}) {
  const unchanged = (values) => String(values.gstin || '').toUpperCase() === String(saved.gstin || '').toUpperCase()
    && String(values.state_code || '') === String(saved.state_code || '')
  return {
    business_name: [required],
    gstin: [required, keepSaved(saved.gstin, gstin)],
    state: [required],
    state_code: [required, keepSaved(saved.state_code, stateCode), (value, values) => (saved.gstin && unchanged(values) ? null : gstinMatchesState(values.gstin, value))],
    registered_address: [required],
  }
}
const FIELD_ORDER = ['business_name', 'trade_name', 'gstin', 'state', 'state_code', 'registered_address', 'contact_details']

export default function BusinessProfilePage() {
  const { user } = useAuth()
  const toast = useToast()
  const isAdmin = user?.role === 'admin'
  const [formData, setFormData] = useState(EMPTY_PROFILE)
  const [hasLogo, setHasLogo] = useState(false)
  const [busy, setBusy] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [errors, setErrors] = useState({})
  const formRef = useRef(null)
  const savedRef = useRef({})

  const load = useCallback(() => {
    setBusy(true); setError(''); setLoadFailed(false)
    fetchBusinessProfile()
      .then((data) => {
        savedRef.current = { gstin: data.gstin || '', state_code: data.state_code || '' }
        setFormData({
          business_name: data.business_name || '',
          trade_name: data.trade_name || '',
          gstin: data.gstin || '',
          registered_address: data.registered_address || '',
          state: data.state || '',
          state_code: data.state_code || '',
          contact_details: data.contact_details || '',
          round_off_invoice_total: data.round_off_invoice_total !== false,
          show_stockbill_credit: Boolean(data.show_stockbill_credit),
        })
        setHasLogo(Boolean(data.has_logo))
      })
      .catch((err) => { setError(apiErrorMessage(err)); setLoadFailed(true) })
      .finally(() => setBusy(false))
  }, [])

  useEffect(() => { load() }, [load])

  function handleChange(e) {
    const { name, value, type, checked } = e.target
    const next = type === 'checkbox' ? checked : (name === 'gstin' ? value.toUpperCase() : value)
    setFormData((prev) => ({ ...prev, [name]: next }))
    // A fixed field stops showing its old error as soon as the user edits it.
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: undefined }))
  }

  function handleBlur(e) {
    const { name } = e.target
    const rules = profileRules(savedRef.current)
    if (!rules[name]) return
    const message = validateForm(formData, { [name]: rules[name] })[name]
    setErrors((prev) => ({ ...prev, [name]: message }))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    const found = validateForm(formData, profileRules(savedRef.current))
    if (Object.keys(found).length > 0) {
      setErrors(found)
      toast.error('Please correct the highlighted fields.')
      const first = FIELD_ORDER.find((name) => found[name])
      formRef.current?.querySelector(`[name="${first}"]`)?.focus()
      return
    }
    setErrors({})
    setSaving(true)
    try {
      await updateBusinessProfile(formData)
      savedRef.current = { gstin: formData.gstin || '', state_code: formData.state_code || '' }
      toast.success('Business profile updated successfully.')
    } catch (err) {
      const { fieldErrors, nonFieldError } = mapFieldErrors(err)
      setErrors(fieldErrors)
      if (Object.keys(fieldErrors).length > 0) toast.error('Please correct the highlighted fields.')
      else {
        const message = nonFieldError || apiErrorMessage(err, { action: 'updating business profile' })
        setError(message)
        toast.error(message)
      }
    } finally {
      setSaving(false)
    }
  }

  if (!isAdmin) {
    return <section className="page-section">
      <StatusMessage>You do not have permission to view business profile settings.</StatusMessage>
    </section>
  }

  if (busy) {
    return <section className="page-section"><div className="report-loading"><Spinner label="Loading business profile..." /></div></section>
  }

  return <section className="page-section">
    <PageHeader
      eyebrow="Settings / Business configuration"
      title="Business Profile"
      subtitle="GST registration, invoice details, and place of supply configuration."
    />
    <StatusMessage>{error}</StatusMessage>

    {loadFailed ? (
      <EmptyState
        icon="alert"
        title="The business profile could not be loaded."
        action={<button type="button" className="btn btn-secondary" onClick={load}><Icon name="refresh" size={16} /> Try again</button>}
      />
    ) : <>
      <form onSubmit={handleSubmit} className="record-form" ref={formRef} noValidate>
        <div className="form-heading">
          <div>
            <p className="eyebrow">Business Profile</p>
            <h2>Update details</h2>
          </div>
        </div>
        <p className="form-note"><span className="field-required" aria-hidden="true">*</span> Required fields</p>

        <div className="form-grid">
          <Field label="Business Name" required error={errors.business_name}>
            <input name="business_name" value={formData.business_name} onChange={handleChange} onBlur={handleBlur} placeholder="Sharma General Store" autoComplete="organization" />
          </Field>
          <Field label="Trade Name" error={errors.trade_name}>
            <input name="trade_name" value={formData.trade_name} onChange={handleChange} placeholder="Sharma Traders" />
          </Field>
          <Field label="GSTIN" required error={errors.gstin} hint="15 characters, e.g. 27AAPFU0939F1ZV">
            <input name="gstin" value={formData.gstin} onChange={handleChange} onBlur={handleBlur} maxLength={15} placeholder="27AAPFU0939F1ZV" autoCapitalize="characters" spellCheck={false} />
          </Field>
          <Field label="State" required error={errors.state}>
            <input name="state" value={formData.state} onChange={handleChange} onBlur={handleBlur} placeholder="Maharashtra" />
          </Field>
          <Field label="State Code" required error={errors.state_code} hint="2-digit GST code, must match the GSTIN">
            <input name="state_code" value={formData.state_code} onChange={handleChange} onBlur={handleBlur} placeholder="27" inputMode="numeric" maxLength={2} />
          </Field>
          <Field label="Registered Address" required error={errors.registered_address} className="span-full">
            <textarea name="registered_address" value={formData.registered_address} onChange={handleChange} onBlur={handleBlur} rows={3} placeholder="Shop 12, Market Road, Pune, Maharashtra 411001" />
          </Field>
          <Field label="Contact Details" error={errors.contact_details} className="span-full">
            <input name="contact_details" value={formData.contact_details} onChange={handleChange} placeholder="9876543210, accounts@shop.in" />
          </Field>
          <div className="span-full">
            <label className="check-row">
              <input
                type="checkbox"
                name="round_off_invoice_total"
                checked={formData.round_off_invoice_total}
                onChange={handleChange}
              />
              Round off invoice total to the nearest rupee
            </label>
            <p className="field-help">
              Rounds only the final bill amount (50 paise and above round up). Applies to invoices posted after you save;
              invoices already issued keep their amounts.
            </p>
          </div>
          <div className="span-full">
            <label className="check-row">
              <input
                type="checkbox"
                name="show_stockbill_credit"
                checked={formData.show_stockbill_credit}
                onChange={handleChange}
              />
              Show &lsquo;Generated by StockBill&rsquo; on invoices
            </label>
            <p className="field-help">A small grey line under each invoice page, outside the invoice border.</p>
          </div>
        </div>

        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined}>
            <Icon name="save" size={16} /> {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>

      <LogoSettings hasLogo={hasLogo} />
    </>}
  </section>
}
