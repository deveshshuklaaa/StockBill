import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { createAdjustment, fetchNextAdjustmentNumber } from '../api/adjustments'
import { apiErrorMessage } from '../api/client'
import { useToast } from '../components/Toast'
import { fetchProductInventory } from '../api/inventory'
import { fetchWarehouses, searchPurchaseProducts } from '../api/purchases'
import ProductForm from '../components/ProductForm'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Field, Icon, PageHeader } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { mapFieldErrors, focusFirstInvalid } from '../utils/formErrors'
import { dateNotFuture, maxDecimals, nonNegativeNumber, positiveNumber, required } from '../utils/validators'
import { formatNetWeight, formatQuantityWithUnit, masterBoxSize } from '../utils/format'


function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

const REASONS_IN = ['Physical Count Increase', 'Found Stock', 'Other']
const REASONS_OUT = ['Physical Count Decrease', 'Damaged', 'Expired', 'Missing/Short', 'Other']

export default function NewStockAdjustmentPage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const isAdmin = user?.role === 'admin'

  const [warehouses, setWarehouses] = useState([])
  const [warehouseId, setWarehouseId] = useState('')
  const [productSearch, setProductSearch] = useState('')
  const [productResults, setProductResults] = useState([])
  const [productBusy, setProductBusy] = useState(false)
  const [selectedProduct, setSelectedProduct] = useState(null)
  const [inventoryBalance, setInventoryBalance] = useState(null)
  const [balanceBusy, setBalanceBusy] = useState(false)

  const [adjustmentType, setAdjustmentType] = useState('STOCK_ADJUSTMENT_IN')
  const [unit, setUnit] = useState('piece')
  const [quantity, setQuantity] = useState('')
  const [costPerPiece, setCostPerPiece] = useState('')
  const [reason, setReason] = useState('Physical Count Increase')
  const [note, setNote] = useState('')
  const [effectiveDate, setEffectiveDate] = useState(today())
  const [nextNumber, setNextNumber] = useState('')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [errors, setErrors] = useState({})
  const toast = useToast()

  // Load initial warehouses & preview next number
  useEffect(() => {
    fetchWarehouses({ is_active: 'true' })
      .then((data) => {
        setWarehouses(data || [])
        if (data?.length > 0) {
          setWarehouseId(String(data[0].id))
        }
      })
      .catch(() => {})

    fetchNextAdjustmentNumber(today())
      .then(setNextNumber)
      .catch(() => {})
  }, [])

  // Update preview number when effective date changes
  useEffect(() => {
    if (effectiveDate) {
      fetchNextAdjustmentNumber(effectiveDate)
        .then(setNextNumber)
        .catch(() => {})
    }
  }, [effectiveDate])

  // Debounced product search
  useEffect(() => {
    if (!productSearch.trim() || selectedProduct) {
      setProductResults([])
      return
    }
    const timer = setTimeout(() => {
      setProductBusy(true)
      searchPurchaseProducts(productSearch.trim())
        .then((res) => setProductResults(res.data?.results || res.data || []))
        .catch(() => setProductResults([]))
        .finally(() => setProductBusy(false))
    }, 250)
    return () => clearTimeout(timer)
  }, [productSearch, selectedProduct])

  // Reset reason when direction changes
  useEffect(() => {
    if (adjustmentType === 'STOCK_ADJUSTMENT_IN') {
      setReason(REASONS_IN[0])
    } else {
      setReason(REASONS_OUT[0])
    }
  }, [adjustmentType])

  // Fetch product inventory balance when product or warehouse changes
  useEffect(() => {
    if (!selectedProduct?.id || !warehouseId) {
      setInventoryBalance(null)
      return
    }
    setBalanceBusy(true)
    fetchProductInventory(selectedProduct.id)
      .then((balances) => {
        const bal = balances.find((b) => String(b.warehouse) === String(warehouseId))
        setInventoryBalance(bal || null)
      })
      .catch(() => setInventoryBalance(null))
      .finally(() => setBalanceBusy(false))
  }, [selectedProduct, warehouseId])

  // Units per master box for selected product
  const packSize = useMemo(() => {
    return selectedProduct ? masterBoxSize(selectedProduct) : null
  }, [selectedProduct])

  // When switching product, reset unit if master box not supported
  useEffect(() => {
    if (!packSize && unit === 'master box') {
      setUnit('piece')
    }
  }, [packSize, unit])

  // Calculations for live preview
  const currentStock = Number(inventoryBalance?.quantity_on_hand ?? selectedProduct?.current_stock ?? 0)
  const currentWac = Number(inventoryBalance?.average_cost ?? selectedProduct?.cost_price ?? 0)
  const conversionFactor = unit === 'master box' && packSize ? packSize : 1
  const enteredQty = Number(quantity) || 0
  const baseQuantity = enteredQty > 0 ? enteredQty * conversionFactor : 0

  const isIn = adjustmentType === 'STOCK_ADJUSTMENT_IN'
  const isOut = adjustmentType === 'STOCK_ADJUSTMENT_OUT'

  let newStock = currentStock
  let newWac = currentWac
  let adjustmentValue = 0
  let effectiveUnitCost = 0

  if (isIn) {
    newStock = currentStock + baseQuantity
    effectiveUnitCost = Number(costPerPiece) || 0
    adjustmentValue = baseQuantity * effectiveUnitCost
    if (baseQuantity > 0) {
      if (currentStock <= 0) {
        newWac = effectiveUnitCost
      } else {
        newWac = (currentStock * currentWac + baseQuantity * effectiveUnitCost) / newStock
      }
    }
  } else if (isOut) {
    newStock = Math.max(0, currentStock - baseQuantity)
    effectiveUnitCost = currentWac
    adjustmentValue = baseQuantity * effectiveUnitCost
    newWac = currentWac
  }

  const isInsufficientStock = isOut && baseQuantity > currentStock

  // One rule set drives both submit and blur validation. Returns {field: message}.
  function validate() {
    const found = {}
    if (!selectedProduct) found.product = 'Please select a product.'
    if (!warehouseId) found.warehouse = 'Please select a warehouse.'
    const qtyProblem = required(quantity) || positiveNumber(quantity) || (enteredQty <= 0 ? 'Quantity must be greater than zero.' : null)
    if (qtyProblem) found.quantity = qtyProblem === 'This field is required' ? 'Quantity is required.' : qtyProblem
    else if (isInsufficientStock) found.quantity = 'Insufficient stock for this adjustment.'
    if (isIn) {
      const costProblem = required(costPerPiece) ? 'Adjustment Cost (per Piece) is required for stock additions.' : (nonNegativeNumber(costPerPiece) || maxDecimals(2)(costPerPiece))
      if (costProblem) found.cost = costProblem
    }
    const dateProblem = required(effectiveDate) ? 'Effective date is required.' : (dateNotFuture(effectiveDate) && 'Effective date cannot be in the future.')
    if (dateProblem) found.date = dateProblem
    if (reason === 'Other' && !note.trim()) found.note = "A note is required when reason is 'Other'."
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

  function handleSelectProduct(prod) {
    setSelectedProduct(prod)
    setProductSearch(prod.name)
    setProductResults([])
    setError('')
    setErrors((current) => ({ ...current, product: undefined }))
  }

  function handleClearProduct() {
    setSelectedProduct(null)
    setProductSearch('')
    setProductResults([])
    setInventoryBalance(null)
  }

  async function handleSubmit(e) {
    e.preventDefault()
    const formEl = e.currentTarget
    setError('')

    const found = validate()
    setErrors(found)
    if (Object.keys(found).length) {
      focusFirstInvalid(formEl)
      return
    }

    const payload = {
      product: selectedProduct.id,
      warehouse: Number(warehouseId),
      adjustment_type: adjustmentType,
      quantity: String(enteredQty),
      unit,
      conversion_factor: String(conversionFactor),
      reason,
      note: note.trim(),
      effective_date: effectiveDate,
    }
    if (isIn) {
      payload.cost_per_piece = String(costPerPiece)
    }

    setBusy(true)
    const idempotencyKey = crypto?.randomUUID ? crypto.randomUUID() : `adj-${Date.now()}`
    try {
      const data = await createAdjustment(payload, { idempotencyKey })
      toast.success(`Adjustment ${data.adjustment_number || ''} posted`.replace('  ', ' '))
      navigate(`/inventory/adjustments/${data.id}`)
    } catch (err) {
      const { fieldErrors, nonFieldError } = mapFieldErrors(err)
      const keyMap = { product: 'product', warehouse: 'warehouse', quantity: 'quantity', cost_per_piece: 'cost', effective_date: 'date', note: 'note', reason: 'reason' }
      const mapped = {}
      Object.entries(fieldErrors).forEach(([key, message]) => { mapped[keyMap[key] || 'form'] = message })
      if (err?.response?.status === 400 && (Object.keys(mapped).length || nonFieldError)) {
        const { form: formLevel, ...onFields } = mapped
        setErrors(onFields)
        const text = [nonFieldError, formLevel].filter(Boolean).join(' ')
        if (text) setError(text)
        if (Object.keys(onFields).length) focusFirstInvalid(formEl)
      } else {
        toast.error(apiErrorMessage(err))
      }
    } finally {
      setBusy(false)
    }
  }

  if (!isAdmin) {
    return (
      <section className="page-section">
        <PageHeader eyebrow="Inventory Operations" title="New Stock Adjustment" />
        <EmptyState
          icon="alert"
          title="Access restricted"
          body="Only administrators are authorized to post stock adjustments."
          action={<Link className="btn btn-secondary" to="/inventory/adjustments"><Icon name="eye" size={16} /> View Adjustments</Link>}
        />
      </section>
    )
  }

  const quantityLabel = unit === 'master box' ? 'Quantity in master boxes' : 'Quantity in pieces'

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Inventory Operations"
        title="New Stock Adjustment"
        subtitle={nextNumber ? `Drafting adjustment ${nextNumber}` : 'Record a physical stock correction'}
        actions={<Link className="btn btn-ghost" to="/inventory/adjustments">Cancel</Link>}
      />

      <StatusMessage>{error}</StatusMessage>

      <form onSubmit={handleSubmit} noValidate className="record-form">
        <div className="form-grid">
          {/* Product Selection */}
          <div className="product-search full-width">
            {selectedProduct ? (
              <div className="ui-field">
                <span className="ui-field-label">Product<span className="field-required" aria-hidden="true">*</span></span>
                <div className="stock-selected-product">
                  <div>
                    <strong>{selectedProduct.name}</strong>
                    <span className="stock-meta">
                      {[
                        formatNetWeight(selectedProduct.attributes?.net_weight),
                        selectedProduct.mrp ? `MRP: ₹${selectedProduct.mrp}` : null,
                        selectedProduct.sku ? `SKU: ${selectedProduct.sku}` : null,
                        packSize ? `Pack size: ${packSize} pcs/box` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={handleClearProduct}>
                    Change Product
                  </button>
                </div>
              </div>
            ) : (
              <>
                <Field label="Product" required error={errors.product} hint={productBusy ? 'Searching products...' : undefined}>
                  <input
                    type="text"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Type product name or SKU..."
                    autoFocus
                  />
                </Field>
                {productResults.length > 0 && (
                  <div className="suggestion-list product-suggestions">
                    {productResults.map((p) => {
                      const size = masterBoxSize(p)
                      return (
                        <button type="button" key={p.id} onClick={() => handleSelectProduct(p)}>
                          <strong>{p.name}</strong>
                          <span>
                            {[
                              formatNetWeight(p.attributes?.net_weight),
                              p.mrp ? `MRP: ₹${p.mrp}` : null,
                              p.sku ? `SKU: ${p.sku}` : null,
                              size ? `${size} pcs/box` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </>
            )}
          </div>

          <Field label="Warehouse" required error={errors.warehouse}>
            <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.code})
                </option>
              ))}
            </select>
          </Field>

          <Field label="Adjustment Type" required>
            <select value={adjustmentType} onChange={(e) => setAdjustmentType(e.target.value)}>
              <option value="STOCK_ADJUSTMENT_IN">Increase Stock (+ IN)</option>
              <option value="STOCK_ADJUSTMENT_OUT">Decrease Stock (- OUT)</option>
            </select>
          </Field>

          <Field label="Quantity Unit" required>
            <select value={unit} onChange={(e) => setUnit(e.target.value)}>
              <option value="piece">Piece</option>
              {packSize && (
                <option value="master box">
                  Master Box ({packSize} pcs)
                </option>
              )}
            </select>
          </Field>

          <Field
            label={quantityLabel}
            required
            error={errors.quantity}
            hint={unit === 'master box' && baseQuantity > 0 ? `= ${formatQuantityWithUnit(baseQuantity, 'piece')}` : undefined}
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

          {isIn ? (
            <Field
              label="Adjustment Cost (per Piece)"
              required
              error={errors.cost}
              hint="Weighted-average cost will be recalculated."
            >
              <input
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                className="stock-num"
                value={costPerPiece}
                onChange={(e) => setCostPerPiece(e.target.value)}
                onBlur={() => checkField('cost')}
                placeholder="e.g. 6.66"
              />
            </Field>
          ) : (
            <div className="ui-field">
              <span className="ui-field-label">Cost Basis (Current WAC)</span>
              <div className="stock-readout">
                {balanceBusy ? 'Fetching WAC...' : `Current WAC: ${money(currentWac)} / piece`}
              </div>
              <span className="field-hint">Deductions consume stock at current WAC without altering average cost.</span>
            </div>
          )}

          <Field label="Reason" required error={errors.reason}>
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              {(isIn ? REASONS_IN : REASONS_OUT).map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Effective Date" required error={errors.date}>
            <input
              type="date"
              max={today()}
              value={effectiveDate}
              onChange={(e) => setEffectiveDate(e.target.value)}
              onBlur={() => checkField('date')}
            />
          </Field>

          <Field label="Note / Reference" required={reason === 'Other'} error={errors.note} className="full-width">
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => checkField('note')}
              placeholder={
                reason === 'Other'
                  ? 'Detailed explanation required for Other...'
                  : 'Optional note or inspection reference...'
              }
            />
          </Field>
        </div>

        {/* Live Calculation Preview Card */}
        {selectedProduct && baseQuantity > 0 && (
          <div className={`adj-preview${isInsufficientStock ? ' is-invalid' : ''}`}>
            <h3>Live Calculation Preview ({isIn ? 'Stock Addition' : 'Stock Deduction'})</h3>
            <div className="adj-preview-grid">
              <div>
                <span className="adj-preview-label">Current Stock</span>
                <div className="adj-preview-value stock-num">{formatQuantityWithUnit(currentStock, 'piece')}</div>
              </div>
              <div>
                <span className="adj-preview-label">Adjustment</span>
                <div className={`adj-preview-value stock-num ${isIn ? 'qty-in' : 'qty-out'}`}>
                  {isIn ? `+${formatQuantityWithUnit(baseQuantity, 'piece')}` : `-${formatQuantityWithUnit(baseQuantity, 'piece')}`}
                </div>
              </div>
              <div>
                <span className="adj-preview-label">New Stock</span>
                <div className={`adj-preview-value adj-preview-strong stock-num${isInsufficientStock ? ' qty-out' : ''}`}>
                  {formatQuantityWithUnit(newStock, 'piece')}
                </div>
              </div>
              <div>
                <span className="adj-preview-label">Current WAC</span>
                <div className="adj-preview-value stock-num">{money(currentWac)} / pc</div>
              </div>
              <div>
                <span className="adj-preview-label">{isIn ? 'Adjustment Cost' : 'Cost Snapshot'}</span>
                <div className="adj-preview-value stock-num">{money(effectiveUnitCost)} / pc</div>
              </div>
              <div>
                <span className="adj-preview-label">New WAC</span>
                <div className="adj-preview-value stock-num">{money(newWac)} / pc</div>
              </div>
              <div>
                <span className="adj-preview-label">Adjustment Value</span>
                <div className="adj-preview-value adj-preview-strong stock-num">{money(adjustmentValue)}</div>
              </div>
            </div>

            {isInsufficientStock && (
              <div className="status-message" role="alert">
                Insufficient stock for this adjustment. Available: {currentStock} pieces, Requested:{' '}
                {baseQuantity} pieces.
              </div>
            )}
          </div>
        )}

        <div className="form-actions">
          <Link className="btn btn-ghost" to="/inventory/adjustments">
            Cancel
          </Link>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || isInsufficientStock || !selectedProduct}
            aria-busy={busy || undefined}
          >
            <Icon name="check" size={16} /> {busy ? 'Posting Adjustment...' : 'Post Adjustment'}
          </button>
        </div>
      </form>
    </section>
  )
}
