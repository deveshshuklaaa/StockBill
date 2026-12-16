import { useEffect, useState } from 'react'
import api from '../api/client'
import { useConfirm } from '../hooks/useConfirm'
import { mapFieldErrors as sharedMapFieldErrors, focusFirstInvalid } from '../utils/formErrors'
import { hsn, keepSaved, maxDecimals, nonNegativeNumber, required, validateForm } from '../utils/validators'
import { Field, Icon } from './ui'
import StatusMessage from './StatusMessage'

// Shared metadata-driven product form used by both create (ProductsPage)
// and edit (EditProductPage). Owns core fields, dynamic attribute rendering,
// client-side attribute validation, and backend error mapping — one
// implementation so attribute handling stays identical everywhere.

export const emptyProductForm = {
  name: '', sku: '', brand: '', catalogue_category: '',
  mrp: '',
  units_per_master_box: '',
  base_unit: 'piece', tax: '', hsn_sac: '', is_tax_applicable: true,
  low_stock_threshold: '0',
}

export function productFormFromProduct(product) {
  const masterBox = product.units_per_master_box ?? product.attributes?.units_per_master_box ?? ''
  return {
    name: product.name || '', sku: product.sku || '', brand: product.brand || '',
    catalogue_category: product.catalogue_category || '',
    mrp: product.mrp ?? '',
    units_per_master_box: masterBox !== '' && masterBox != null ? String(masterBox) : '',
    base_unit: product.base_unit || 'piece', tax: product.tax ?? '',
    hsn_sac: product.hsn_sac || '', is_tax_applicable: product.is_tax_applicable !== false,
    low_stock_threshold: product.low_stock_threshold ?? '0',
    // Saved HSN, kept so a legacy code passes validation unchanged. Not sent to the API.
    _saved_hsn_sac: product.hsn_sac || '',
  }
}

export function validateUnitsPerMasterBox(value) {
  if (value === '' || value === null || value === undefined) return ''
  const trimmed = String(value).trim()
  if (!/^\d+$/.test(trimmed)) {
    return 'Units per Master Box must be a positive whole number.'
  }
  const num = Number(trimmed)
  if (num <= 0) {
    return 'Units per Master Box must be greater than 0.'
  }
  return ''
}

export function attributePlaceholder(schema) {
  if (schema.data_type === 'INTEGER') return 'Whole number'
  if (schema.data_type === 'DECIMAL') return `Number${schema.unit ? ` (${schema.unit})` : ''}`
  if (schema.data_type === 'DATE') return 'YYYY-MM-DD'
  return 'Text'
}

export function attributeInputType(schema) {
  if (schema.data_type === 'INTEGER') return 'number'
  if (schema.data_type === 'DECIMAL') return 'number'
  if (schema.data_type === 'DATE') return 'date'
  return 'text'
}

export function attributeStep(schema) {
  if (schema.data_type === 'INTEGER') return '1'
  if (schema.data_type === 'DECIMAL') return 'any'
  return undefined
}

export function attributeErrorText(schema, value) {
  if (schema.is_required && (value === '' || value == null)) return `${schema.name} is required.`
  if (value === '' || value == null) return ''
  if (schema.data_type === 'INTEGER' && !/^-?\d+$/.test(String(value).trim())) return 'Enter a whole number.'
  if (schema.data_type === 'DECIMAL' && Number.isNaN(Number(value))) return 'Enter a valid number.'
  if (schema.data_type === 'DATE' && Number.isNaN(Date.parse(value))) return 'Enter a valid date.'
  return ''
}

// Map a DRF 400 body onto form fields via the shared mapper. Attribute errors
// ({attributes: ['Net weight must ...']}) are routed back onto their inputs
// where recognisable; anything else stays in `attributes` for the banner.
function mapProductErrors(error, schema = []) {
  const { fieldErrors, nonFieldError } = sharedMapFieldErrors(error)
  const mapped = {}
  Object.entries(fieldErrors).forEach(([key, message]) => {
    if (key === 'attributes' || key.startsWith('attributes.')) {
      if (message.includes('units_per_master_box')) {
        mapped.units_per_master_box = message
      } else {
        const match = schema.find((s) => message.includes(s.name) || message.includes(s.code))
        if (match) mapped[match.code] = message
        else mapped.attributes = mapped.attributes ? `${mapped.attributes}, ${message}` : message
      }
    } else {
      mapped[key] = message
    }
  })
  return { fieldErrors: mapped, nonFieldError }
}

// Validate the whole form; returns {field: message}. Used on submit and (per field) on blur.
function validateProductForm(form, schema = [], attributeValues = {}) {
  const errors = validateForm(form, {
    name: [required],
    hsn_sac: [keepSaved(form._saved_hsn_sac, hsn)],
    mrp: [nonNegativeNumber, maxDecimals(2)],
    low_stock_threshold: [nonNegativeNumber],
  })
  const boxError = validateUnitsPerMasterBox(form.units_per_master_box)
  if (boxError) errors.units_per_master_box = boxError
  schema.forEach((s) => {
    if (s.code === 'units_per_master_box') return
    const problem = attributeErrorText(s, attributeValues[s.code])
    if (problem) errors[s.code] = problem
  })
  return errors
}

// Fetch the attribute schema for a category (empty list when none selected).
export async function loadCategorySchema(categoryId) {
  if (!categoryId) return []
  try {
    const { data } = await api.get(`/categories/${categoryId}/attributes/`)
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

export async function loadCategoryOptions() {
  try {
    const { data } = await api.get('/categories/')
    const rows = Array.isArray(data) ? data : data?.results || []
    return { categories: rows, taxRates: await loadTaxRates() }
  } catch {
    return { categories: [], taxRates: [] }
  }
}

async function loadTaxRates() {
  try {
    const { data } = await api.get('/tax-rates/')
    return Array.isArray(data) ? data : data?.results || []
  } catch {
    return []
  }
}

export function buildProductPayload({ form, attributeValues }) {
  const payload = {
    name: form.name,
    sku: form.sku || null,
    brand: form.brand,
    catalogue_category: form.catalogue_category || null,
    mrp: form.mrp === '' ? null : Number(form.mrp),
    base_unit: form.base_unit,
    hsn_sac: form.hsn_sac,
    is_tax_applicable: form.is_tax_applicable,
    low_stock_threshold: Number(form.low_stock_threshold || 0),
    tax: form.tax === '' ? null : Number(form.tax),
    attributes: { ...attributeValues },
  }
  if (form.units_per_master_box !== '' && form.units_per_master_box != null) {
    const boxNum = Number(form.units_per_master_box)
    payload.units_per_master_box = boxNum
    payload.attributes.units_per_master_box = boxNum
  } else {
    payload.units_per_master_box = null
    delete payload.attributes.units_per_master_box
  }
  return payload
}

export default function ProductForm({
  mode = 'create',
  form,
  setForm,
  attributeValues,
  setAttributeValues,
  categories,
  taxRates,
  schema,
  fieldErrors,
  firstInputRef,
  onCancel,
  onSubmit,
  submitting,
  submitLabel,
}) {
  const confirm = useConfirm()
  const [categoryChoice, setCategoryChoice] = useState(null)
  // Errors found on blur; cleared as the user edits. Submit/server errors arrive via `fieldErrors`.
  const [blurErrors, setBlurErrors] = useState({})
  const errorFor = (name) => fieldErrors[name] || blurErrors[name]

  useEffect(() => {
    const match = categories.find((c) => String(c.id) === String(form.catalogue_category))
    setCategoryChoice(match || null)
  }, [form.catalogue_category, categories])

  function checkField(name) {
    const all = validateProductForm(form, schema, attributeValues)
    setBlurErrors((current) => {
      const next = { ...current }
      if (all[name]) next[name] = all[name]
      else delete next[name]
      return next
    })
  }

  function clearBlur(name) {
    setBlurErrors((current) => {
      if (!current[name]) return current
      const next = { ...current }
      delete next[name]
      return next
    })
  }

  function change(event) {
    const { name, value, type, checked } = event.target
    clearBlur(name)
    setForm((current) => ({ ...current, [name]: type === 'checkbox' ? checked : value }))
  }

  function changeAttribute(code, value) {
    clearBlur(code)
    setAttributeValues((current) => ({ ...current, [code]: value }))
  }

  async function changeCategory(event) {
    const newCategoryId = event.target.value
    const newSchema = await loadCategorySchema(newCategoryId)
    // Warn before dropping values that do not exist in the new category's schema.
    const newCodes = new Set(newSchema.map((s) => s.code))
    const dropping = Object.keys(attributeValues).filter(
      (code) => !newCodes.has(code) && attributeValues[code] !== '' && attributeValues[code] != null,
    )
    const preserved = {}
    Object.entries(attributeValues).forEach(([code, value]) => {
      if (newCodes.has(code)) preserved[code] = value
    })
    if (dropping.length > 0) {
      const ok = await confirm({
        title: 'Change category?',
        body: `Changing the category will discard: ${dropping.join(', ')}.`,
        tone: 'danger',
        confirmLabel: 'Discard and change',
      })
      if (!ok) return // keep old selection
    }
    setForm((current) => ({ ...current, catalogue_category: newCategoryId }))
    setAttributeValues(preserved)
  }

  const visibleSchema = schema.filter((s) => s.code !== 'units_per_master_box')
  const blur = (name) => () => checkField(name)

  return <form className="record-form product-form" onSubmit={onSubmit} noValidate>
    <div className="form-heading">
      <div>
        <p className="eyebrow">{mode === 'edit' ? 'Edit record' : 'New record'}</p>
        <h2>{mode === 'edit' ? 'Update product' : 'Add product'}</h2>
      </div>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}><Icon name="x" size={14} /> Close</button>
    </div>

    <StatusMessage>{Array.isArray(fieldErrors.attributes) ? fieldErrors.attributes.join(', ') : fieldErrors.attributes}</StatusMessage>

    <p className="eyebrow">Basic details</p>
    <div className="form-grid">
      <Field label="Product name" required error={errorFor('name')}>
        <input ref={firstInputRef} name="name" value={form.name} onChange={change} onBlur={blur('name')} placeholder="Chheda Banana Chips 200g" maxLength={255} />
      </Field>
      <Field label="SKU (internal)" error={errorFor('sku')} hint="Leave blank for none">
        <input name="sku" value={form.sku} onChange={change} placeholder="CHD-BNC-200" />
      </Field>
      <Field label="Category" error={errorFor('catalogue_category')}>
        <select name="catalogue_category" value={form.catalogue_category} onChange={changeCategory}><option value="">None</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_active ? '' : ' (inactive)'}</option>)}</select>
      </Field>
      <Field label="Brand" error={errorFor('brand')}>
        <input name="brand" value={form.brand} onChange={change} placeholder="Chheda" />
      </Field>
    </div>

    {categoryChoice && visibleSchema.length > 0 && <>
      <p className="eyebrow">{categoryChoice.name} attributes</p>
      <div className="form-grid">
        {visibleSchema.map((s) => {
          const value = attributeValues[s.code] ?? ''
          const label = `${s.name}${s.unit ? ` (${s.unit})` : ''}`
          const common = { error: errorFor(s.code), required: Boolean(s.is_required), hint: s.description || undefined }
          if (s.data_type === 'CHOICE') {
            return <Field key={s.code} label={label} {...common}>
              <select value={value} onChange={(e) => changeAttribute(s.code, e.target.value)} onBlur={blur(s.code)}>
                <option value="">Select {s.name}...</option>
                {s.choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
              </select>
            </Field>
          }
          if (s.data_type === 'BOOLEAN') {
            return <Field key={s.code} label={label} {...common}>
              <select value={value} onChange={(e) => changeAttribute(s.code, e.target.value === '' ? '' : e.target.value === 'true')}>
                <option value="">Not set</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </Field>
          }
          return <Field key={s.code} label={label} {...common}>
            <input
              type={attributeInputType(s)}
              step={attributeStep(s)}
              value={value}
              onChange={(e) => changeAttribute(s.code, e.target.value)}
              onBlur={blur(s.code)}
              placeholder={attributePlaceholder(s)}
            />
          </Field>
        })}
      </div>
    </>}

    <p className="eyebrow">Commercial</p>
    <div className="form-grid">
      <Field label="MRP (printed)" error={errorFor('mrp')} hint="Manufacturer's printed maximum retail price. Purchase cost comes from posted purchases; selling rates come from the actual invoice.">
        <input name="mrp" type="number" min="0" step="0.01" inputMode="decimal" value={form.mrp} onChange={change} onBlur={blur('mrp')} placeholder="550.00" className="inv-num" />
      </Field>
    </div>

    <p className="eyebrow">Unit and packaging</p>
    <div className="form-grid">
      <Field label="Base unit" error={errorFor('base_unit')}>
        <select name="base_unit" value={form.base_unit} onChange={change}><option value="piece">Piece</option><option value="box">Box</option><option value="carton">Carton</option></select>
      </Field>
      <Field label="Units per Master Box" error={errorFor('units_per_master_box')} hint="Pieces per master box, e.g. 24. Leave blank if not applicable.">
        <input
          name="units_per_master_box"
          type="number"
          min="1"
          step="1"
          value={form.units_per_master_box ?? ''}
          onChange={change}
          onBlur={blur('units_per_master_box')}
          placeholder="24"
          className="inv-num"
        />
      </Field>
      <Field label="GST tax rate" error={errorFor('tax')}>
        <select name="tax" value={form.tax} onChange={change}><option value="">None configured</option>{taxRates.map((rate) => <option key={rate.id} value={rate.id}>{rate.name} ({Number(rate.rate).toFixed(0)}%)</option>)}</select>
      </Field>
      <Field label="HSN/SAC" error={errorFor('hsn_sac')} hint="4, 6 or 8 digits">
        <input name="hsn_sac" value={form.hsn_sac} onChange={change} onBlur={blur('hsn_sac')} placeholder="0405" inputMode="numeric" maxLength={8} />
      </Field>
      <label className="checkbox-label"><input type="checkbox" name="is_tax_applicable" checked={form.is_tax_applicable} onChange={change} /> Tax applicable</label>
      <Field label="Low-stock threshold" error={errorFor('low_stock_threshold')} hint="Shows a Low stock badge at or below this quantity">
        <input name="low_stock_threshold" type="number" min="0" step="0.001" value={form.low_stock_threshold} onChange={change} onBlur={blur('low_stock_threshold')} placeholder="10" className="inv-num" />
      </Field>
    </div>

    <div className="form-actions">
      <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
      <button type="submit" className="btn btn-primary" disabled={submitting} aria-busy={submitting || undefined}>{submitting ? 'Saving...' : <><Icon name="save" size={16} /> {submitLabel}</>}</button>
    </div>
  </form>
}

// Shared helpers, attached to the component so other forms can reuse them without extra named exports.
ProductForm.validate = validateProductForm
ProductForm.mapErrors = mapProductErrors
