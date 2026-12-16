import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import {
  createOpeningStock,
  fetchNextOpeningStockNumber,
  previewOpeningStock,
} from '../api/openingStock'
import { fetchAllProducts } from '../api/inventory'
import { fetchWarehouses } from '../api/warehouses'
import ProductForm from '../components/ProductForm'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Field, Icon, PageHeader } from '../components/ui'
import { useToast } from '../components/Toast'
import { useAuth } from '../context/AuthContext'
import { mapFieldErrors, focusFirstInvalid } from '../utils/formErrors'
import { dateNotFuture, maxDecimals, nonNegativeNumber, positiveNumber, required } from '../utils/validators'


function todayISO() {
  return new Date().toISOString().split('T')[0]
}

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

const REASONS = [
  'Inventory Initialization',
  'Physical Count',
  'Pre-existing Stock',
  'Other',
]

export default function NewOpeningStockPage() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const navigate = useNavigate()
  const toast = useToast()

  const [products, setProducts] = useState([])
  const [warehouses, setWarehouses] = useState([])
  const [nextNumber, setNextNumber] = useState('OS/...')

  // Form State
  const [productId, setProductId] = useState('')
  const [warehouseId, setWarehouseId] = useState('')
  const [unit, setUnit] = useState('piece')
  const [quantity, setQuantity] = useState('')
  const [costPerPiece, setCostPerPiece] = useState('')
  const [effectiveDate, setEffectiveDate] = useState(todayISO())
  const [reason, setReason] = useState('Inventory Initialization')
  const [note, setNote] = useState('')

  // Preview state
  const [preview, setPreview] = useState(null)
  const [previewError, setPreviewError] = useState('')
  const [previewing, setPreviewing] = useState(false)

  // Submission state
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [errors, setErrors] = useState({})

  const selectedProduct = products.find((p) => String(p.id) === String(productId))
  const masterBoxSize =
    selectedProduct?.attributes?.units_per_master_box ||
    selectedProduct?.unit_conversion_factor ||
    1

  useEffect(() => {
    // Load products and active warehouses
    fetchAllProducts({ is_active: true })
      .then(setProducts)
      .catch(() => {})

    fetchWarehouses({ is_active: 'true' })
      .then((data) => {
        const list = Array.isArray(data) ? data : data?.results || []
        setWarehouses(list)
        if (list.length > 0) {
          setWarehouseId(String(list[0].id || list[0].warehouse))
        }
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!effectiveDate) return
    fetchNextOpeningStockNumber(effectiveDate)
      .then((num) => setNextNumber(typeof num === 'string' ? num : (num?.next_number || 'OS/...')))
      .catch(() => {})
  }, [effectiveDate])

  // Live preview calculation via backend
  useEffect(() => {
    if (!productId || !warehouseId || !quantity || Number(quantity) <= 0 || !costPerPiece || Number(costPerPiece) < 0) {
      setPreview(null)
      setPreviewError('')
      return
    }

    const conversionFactor = unit === 'master box' ? Number(masterBoxSize) : 1
    const timer = setTimeout(() => {
      setPreviewing(true)
      setPreviewError('')
      previewOpeningStock({
        product: Number(productId),
        warehouse: Number(warehouseId),
        quantity: Number(quantity),
        unit,
        conversion_factor: conversionFactor,
        cost_per_piece: Number(costPerPiece),
        reason,
        note,
        effective_date: effectiveDate,
      })
        .then((res) => {
          setPreview(res)
          setPreviewError('')
        })
        .catch((err) => {
          setPreview(null)
          setPreviewError(apiErrorMessage(err))
        })
        .finally(() => setPreviewing(false))
    }, 250)

    return () => clearTimeout(timer)
  }, [
    productId,
    warehouseId,
    unit,
    quantity,
    costPerPiece,
    masterBoxSize,
    reason,
    note,
    effectiveDate,
  ])

  // One rule set drives both submit and blur validation. Returns {field: message}.
  function validate() {
    const found = {}
    if (required(effectiveDate)) found.effective_date = 'Effective date is required.'
    else if (dateNotFuture(effectiveDate)) found.effective_date = 'Effective date cannot be in the future.'
    if (!warehouseId) found.warehouse = 'Please select a warehouse.'
    if (!productId) found.product = 'Please select a product.'
    if (required(quantity)) found.quantity = 'Quantity is required.'
    else found.quantity = positiveNumber(quantity) || maxDecimals(3)(quantity) || undefined
    if (required(costPerPiece)) found.cost_per_piece = 'Cost per piece is required.'
    else found.cost_per_piece = nonNegativeNumber(costPerPiece) || maxDecimals(2)(costPerPiece) || undefined
    if (reason === 'Other' && !note.trim()) found.note = "Please provide a note when reason is 'Other'."
    Object.keys(found).forEach((key) => { if (!found[key]) delete found[key] })
    return found
  }

  function checkField(name) {
    const found = validate()
    setErrors((current) => {
      const next = { ...current }
      if (found[name]) next[name] = found[name]
      else delete next[name]
      return next
    })
  }

  async function handleSubmit(e) {
    e.preventDefault()
    const formEl = e.currentTarget
    setError('')

    if (!isAdmin) {
      setError('Only administrators are authorized to post opening stock.')
      return
    }

    const found = validate()
    setErrors(found)
    if (Object.keys(found).length) {
      focusFirstInvalid(formEl)
      return
    }

    setSubmitting(true)
    const conversionFactor = unit === 'master box' ? Number(masterBoxSize) : 1
    const idempotencyKey = crypto.randomUUID()

    try {
      const result = await createOpeningStock(
        {
          product: Number(productId),
          warehouse: Number(warehouseId),
          quantity: Number(quantity),
          unit,
          conversion_factor: conversionFactor,
          cost_per_piece: Number(costPerPiece),
          reason,
          note: note.trim(),
          effective_date: effectiveDate,
        },
        { idempotencyKey }
      )
      toast.success(`Opening stock ${result.opening_stock_number || ''} posted`.replace('  ', ' '))
      navigate(`/inventory/opening-stock/${result.id}`)
    } catch (err) {
      const { fieldErrors, nonFieldError } = mapFieldErrors(err)
      const keyMap = { product: 'product', warehouse: 'warehouse', quantity: 'quantity', cost_per_piece: 'cost_per_piece', effective_date: 'effective_date', note: 'note', reason: 'reason', unit: 'unit' }
      const mapped = {}
      const leftover = []
      Object.entries(fieldErrors).forEach(([key, message]) => {
        if (keyMap[key]) mapped[keyMap[key]] = message
        else leftover.push(message)
      })
      if (err?.response?.status === 400 && (Object.keys(mapped).length || nonFieldError || leftover.length)) {
        setErrors(mapped)
        const text = [nonFieldError, ...leftover].filter(Boolean).join(' ')
        if (text) setError(text)
        if (Object.keys(mapped).length) focusFirstInvalid(formEl)
      } else {
        toast.error(apiErrorMessage(err))
      }
    } finally {
      setSubmitting(false)
    }
  }

  if (!isAdmin) {
    return (
      <section className="page-section">
        <PageHeader eyebrow="Inventory Operations" title="New Opening Stock" />
        <EmptyState
          icon="alert"
          title="Access restricted"
          body="Only administrators are authorized to post opening stock."
          action={<Link className="btn btn-secondary" to="/inventory/opening-stock"><Icon name="eye" size={16} /> View Opening Stock Records</Link>}
        />
      </section>
    )
  }

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Inventory Operations / Opening Stock"
        title="New Opening Stock Entry"
        subtitle="Initialize pre-existing inventory before StockBill operations began."
        actions={<Link className="btn btn-ghost" to="/inventory/opening-stock"><Icon name="arrow-left" size={16} /> Back to List</Link>}
      />

      <StatusMessage type="error">{error}</StatusMessage>

      <form className="record-form" onSubmit={handleSubmit} id="new-opening-stock-form" noValidate>
        <div className="form-heading">
          <div>
            <p className="eyebrow">Number Sequence Preview</p>
            <h2>{nextNumber}</h2>
          </div>
        </div>

        <div className="form-grid">
          <Field label="Effective Date" required error={errors.effective_date} hint="Historical or current date (cannot be future).">
            <input
              type="date"
              value={effectiveDate}
              max={todayISO()}
              onChange={(e) => setEffectiveDate(e.target.value)}
              onBlur={() => checkField('effective_date')}
            />
          </Field>

          <Field label="Warehouse" required error={errors.warehouse} hint="Only active warehouses can receive opening inventory.">
            <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} onBlur={() => checkField('warehouse')}>
              <option value="">Select an active warehouse...</option>
              {warehouses.map((w) => (
                <option key={w.id || w.warehouse} value={w.id || w.warehouse}>
                  {w.name} ({w.code})
                </option>
              ))}
            </select>
          </Field>

          <Field label="Product" required error={errors.product} className="full-width">
            <select
              value={productId}
              onChange={(e) => {
                setProductId(e.target.value)
                setUnit('piece')
              }}
              onBlur={() => checkField('product')}
            >
              <option value="">Select a product to initialize...</option>
              {products.map((p) => {
                const mb = p.attributes?.units_per_master_box
                return (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.sku ? `[${p.sku}]` : ''} — MRP ₹{p.mrp || '0.00'}
                    {mb ? ` (${mb} pcs/box)` : ''}
                  </option>
                )
              })}
            </select>
          </Field>

          <Field label="Unit of Entry" required error={errors.unit}>
            <select value={unit} onChange={(e) => setUnit(e.target.value)}>
              <option value="piece">Piece (Base unit)</option>
              {selectedProduct?.attributes?.units_per_master_box && (
                <option value="master box">
                  Master Box ({selectedProduct.attributes.units_per_master_box} pcs/box)
                </option>
              )}
            </select>
          </Field>

          <Field
            label="Entered Quantity"
            required
            error={errors.quantity}
            hint={unit === 'master box' ? `= ${Number(quantity || 0) * Number(masterBoxSize)} base pieces` : undefined}
          >
            <input
              type="number"
              step="any"
              min="0.001"
              inputMode="decimal"
              className="stock-num"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              onBlur={() => checkField('quantity')}
              placeholder="e.g. 12"
            />
          </Field>

          <Field
            label="Cost per Piece (₹)"
            required
            error={errors.cost_per_piece}
            className="full-width"
            hint="Cost is strictly PER PIECE / BASE UNIT. Never enter the master box cost here."
          >
            <input
              type="number"
              step="0.01"
              min="0.00"
              inputMode="decimal"
              className="stock-num"
              value={costPerPiece}
              onChange={(e) => setCostPerPiece(e.target.value)}
              onBlur={() => checkField('cost_per_piece')}
              placeholder="e.g. 7.10"
            />
          </Field>

          <Field label="Reason" required error={errors.reason}>
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Note" required={reason === 'Other'} error={errors.note}>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => checkField('note')}
              placeholder={reason === 'Other' ? 'Required when reason is Other' : 'Optional notes or audit context'}
            />
          </Field>
        </div>

        {/* Live Calculation Preview Banner */}
        <div className={`adj-preview preview-banner${previewError ? ' is-invalid' : ''}`}>
          <h3>{previewError ? 'Validation Warning' : 'Authoritative Valuation Preview'}</h3>

          {previewError && <p className="adj-preview-message">{previewError}</p>}

          {previewing && <p className="adj-preview-message stock-muted">Calculating backend preview...</p>}

          {!previewError && preview && (
            <div className="adj-preview-grid">
              <div>
                <span className="adj-preview-label">Base Quantity</span>
                <div className="adj-preview-value adj-preview-strong stock-num">
                  {Number(preview.base_quantity).toLocaleString('en-IN')} pcs
                </div>
              </div>
              <div>
                <span className="adj-preview-label">Unit Cost</span>
                <div className="adj-preview-value adj-preview-strong stock-num">
                  {money(preview.cost_per_piece)} / pc
                </div>
              </div>
              <div>
                <span className="adj-preview-label">Total Opening Valuation</span>
                <div className="adj-preview-value adj-preview-strong stock-num qty-in">
                  {money(preview.opening_value)}
                </div>
              </div>
              <div>
                <span className="adj-preview-label">Initial WAC</span>
                <div className="adj-preview-value adj-preview-strong stock-num">
                  {money(preview.cost_per_piece)}
                </div>
              </div>
            </div>
          )}

          {!preview && !previewError && !previewing && (
            <p className="adj-preview-message stock-muted">
              Select a product, warehouse, quantity, and cost per piece to preview the authoritative inventory valuation.
            </p>
          )}
        </div>

        <div className="form-actions">
          <Link className="btn btn-ghost" to="/inventory/opening-stock">
            Cancel
          </Link>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || Boolean(previewError)}
            aria-busy={submitting || undefined}
            id="btn-submit-opening-stock"
          >
            <Icon name="check" size={16} /> {submitting ? 'Initializing...' : 'Post Opening Stock'}
          </button>
        </div>
      </form>
    </section>
  )
}
