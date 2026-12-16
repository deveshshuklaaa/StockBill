import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { useToast } from '../components/Toast'
import { fetchProductInventory } from '../api/inventory'
import { fetchWarehouses, searchPurchaseProducts } from '../api/purchases'
import { createTransfer, fetchNextTransferNumber } from '../api/transfers'
import ProductForm from '../components/ProductForm'
import StatusMessage from '../components/StatusMessage'
import { Field, Icon, PageHeader } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { mapFieldErrors, focusFirstInvalid } from '../utils/formErrors'
import { formatQuantityWithUnit, masterBoxSize } from '../utils/format'


function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

const REASONS = [
  'Stock Replenishment',
  'Inter-branch Transfer',
  'Order Fulfillment',
  'Excess Stock Rebalancing',
  'Other',
]

// One balance row per warehouse for a product, as returned by /inventory-balances/.
function balanceIn(balances, warehouseId) {
  if (!balances || !warehouseId) return null
  return balances.find((b) => String(b.warehouse) === String(warehouseId)) || null
}

export default function NewWarehouseTransferPage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const isAdmin = user?.role === 'admin'

  const [warehouses, setWarehouses] = useState([])
  const [sourceWarehouseId, setSourceWarehouseId] = useState('')
  const [destinationWarehouseId, setDestinationWarehouseId] = useState('')

  const [productSearch, setProductSearch] = useState('')
  const [productResults, setProductResults] = useState([])
  const [productBusy, setProductBusy] = useState(false)
  const [activeSuggestion, setActiveSuggestion] = useState(0)

  // Product rows: { key, product, quantity, unit }
  const [lines, setLines] = useState([])
  // productId -> balances[] (undefined while loading)
  const [balancesByProduct, setBalancesByProduct] = useState({})
  const qtyRefs = useRef({})
  const searchRef = useRef(null)
  const pendingFocus = useRef(null)

  const [reason, setReason] = useState('Stock Replenishment')
  const [note, setNote] = useState('')
  const [effectiveDate, setEffectiveDate] = useState(today())
  const [nextNumber, setNextNumber] = useState('')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [serverErrors, setServerErrors] = useState({})
  const toast = useToast()

  // Load warehouses & initial preview number
  useEffect(() => {
    fetchWarehouses({ is_active: 'true' })
      .then((data) => {
        const activeWarehouses = data || []
        setWarehouses(activeWarehouses)
        if (activeWarehouses.length > 0) {
          setSourceWarehouseId(String(activeWarehouses[0].id))
          if (activeWarehouses.length > 1) {
            setDestinationWarehouseId(String(activeWarehouses[1].id))
          }
        }
      })
      .catch(() => {})

    fetchNextTransferNumber(today())
      .then(setNextNumber)
      .catch(() => {})
  }, [])

  // Update preview number when date changes
  useEffect(() => {
    if (effectiveDate) {
      fetchNextTransferNumber(effectiveDate)
        .then(setNextNumber)
        .catch(() => {})
    }
  }, [effectiveDate])

  // Debounced product search
  useEffect(() => {
    if (!productSearch.trim()) {
      setProductResults([])
      return
    }
    const timer = setTimeout(() => {
      setProductBusy(true)
      searchPurchaseProducts(productSearch.trim())
        .then((res) => {
          setProductResults(res.data?.results || res.data || [])
          setActiveSuggestion(0)
        })
        .catch(() => setProductResults([]))
        .finally(() => setProductBusy(false))
    }, 250)
    return () => clearTimeout(timer)
  }, [productSearch])

  // Focus the quantity of a row that was just added (or bumped).
  useEffect(() => {
    const key = pendingFocus.current
    if (key == null) return
    pendingFocus.current = null
    const el = qtyRefs.current[key]
    if (el) {
      el.focus()
      el.select?.()
    }
  }, [lines])

  function loadBalances(productId) {
    fetchProductInventory(productId)
      .then((balances) => setBalancesByProduct((prev) => ({ ...prev, [productId]: balances || [] })))
      .catch(() => setBalancesByProduct((prev) => ({ ...prev, [productId]: [] })))
  }

  function addProduct(product) {
    const existing = lines.find((l) => l.product.id === product.id)
    if (existing) {
      // Same product again: one row per product, so bump its quantity.
      setLines(lines.map((l) => (l.key === existing.key ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l)))
      pendingFocus.current = existing.key
    } else {
      setLines([...lines, { key: product.id, product, quantity: '', unit: 'piece' }])
      pendingFocus.current = product.id
      if (!(product.id in balancesByProduct)) loadBalances(product.id)
    }
    setProductSearch('')
    setProductResults([])
    setActiveSuggestion(0)
  }

  function updateLine(key, field, value) {
    setLines(lines.map((l) => (l.key === key ? { ...l, [field]: value } : l)))
  }

  function removeLine(key) {
    delete qtyRefs.current[key]
    setLines(lines.filter((l) => l.key !== key))
  }

  function handleSearchKeyDown(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (productResults.length) setActiveSuggestion((i) => (i + 1) % productResults.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (productResults.length) setActiveSuggestion((i) => (i - 1 + productResults.length) % productResults.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (productResults[activeSuggestion]) addProduct(productResults[activeSuggestion])
    } else if (e.key === 'Escape') {
      setProductSearch('')
      setProductResults([])
    }
  }

  // Per-row figures: pack size, base pieces, source stock/WAC, value, shortfall.
  const rows = useMemo(
    () =>
      lines.map((l) => {
        const packSize = masterBoxSize(l.product)
        const unit = l.unit === 'master box' && packSize ? 'master box' : 'piece'
        const conversionFactor = unit === 'master box' ? packSize : 1
        const enteredQty = Number(l.quantity) || 0
        const baseQuantity = enteredQty > 0 ? enteredQty * conversionFactor : 0
        const balances = balancesByProduct[l.product.id]
        const loading = balances === undefined
        const source = balanceIn(balances, sourceWarehouseId)
        const dest = balanceIn(balances, destinationWarehouseId)
        const sourceStock = Number(source?.quantity_on_hand ?? 0)
        const sourceWac = Number(source?.average_cost ?? 0)
        return {
          ...l,
          packSize,
          unit,
          conversionFactor,
          enteredQty,
          baseQuantity,
          loading,
          hasSourceRecord: Boolean(source),
          sourceStock,
          sourceWac,
          destStock: Number(dest?.quantity_on_hand ?? 0),
          value: baseQuantity * sourceWac,
          // Only flag a shortfall against a known balance; the server checks again under lock.
          short: Boolean(source) && baseQuantity > sourceStock,
          missingQty: enteredQty <= 0,
        }
      }),
    [lines, balancesByProduct, sourceWarehouseId, destinationWarehouseId]
  )

  const totalPieces = rows.reduce((sum, r) => sum + r.baseQuantity, 0)
  const totalValue = rows.reduce((sum, r) => sum + r.value, 0)
  const shortRows = rows.filter((r) => r.short)

  // Validations
  const sameWarehouse = Boolean(
    sourceWarehouseId && destinationWarehouseId && sourceWarehouseId === destinationWarehouseId
  )
  const futureDate = effectiveDate > today()
  const otherNeedsNote = reason === 'Other' && !note.trim()

  const canSubmit = Boolean(
    isAdmin &&
      rows.length > 0 &&
      rows.every((r) => !r.missingQty) &&
      shortRows.length === 0 &&
      sourceWarehouseId &&
      destinationWarehouseId &&
      !sameWarehouse &&
      !futureDate &&
      reason &&
      !otherNeedsNote &&
      !submitting
  )

  const handleSubmit = async (event) => {
    event?.preventDefault?.()
    if (!canSubmit) return
    const formEl = event?.currentTarget?.closest?.('section') || document

    setSubmitting(true)
    setError('')
    setServerErrors({})

    const idempotencyKey = `trf-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`
    const payload = {
      source_warehouse: Number(sourceWarehouseId),
      destination_warehouse: Number(destinationWarehouseId),
      line_items: rows.map((r) => ({
        product: r.product.id,
        quantity: String(r.enteredQty),
        unit: r.unit,
        conversion_factor: String(r.conversionFactor),
      })),
      reason,
      note: note.trim(),
      effective_date: effectiveDate,
    }

    try {
      const result = await createTransfer(payload, { idempotencyKey })
      toast.success(`Transfer ${result.transfer_number || ''} completed`.replace('  ', ' '))
      navigate(`/inventory/transfers/${result.id}`)
    } catch (err) {
      const { fieldErrors, nonFieldError } = mapFieldErrors(err)
      const keyMap = { source_warehouse: 'source', destination_warehouse: 'destination', effective_date: 'date', reason: 'reason', note: 'note' }
      const mapped = {}
      const leftover = []
      Object.entries(fieldErrors).forEach(([key, message]) => {
        if (keyMap[key]) mapped[keyMap[key]] = message
        else leftover.push(message)
      })
      if (err?.response?.status === 400 && (Object.keys(mapped).length || nonFieldError || leftover.length)) {
        setServerErrors(mapped)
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

  const sourceName = warehouses.find((w) => String(w.id) === String(sourceWarehouseId))?.name || 'source'
  const destinationName = warehouses.find((w) => String(w.id) === String(destinationWarehouseId))?.name || 'destination'

  return (
    <section className="page-section invoice-page">
      <PageHeader
        eyebrow="Inventory / warehouse transfer"
        title="New warehouse transfer"
        subtitle={<>Next number: <strong>{nextNumber || '—'}</strong></>}
        actions={<Link className="btn btn-ghost" to="/inventory/transfers"><Icon name="arrow-left" size={16} /> Back to transfers</Link>}
      />

      <StatusMessage>{error}</StatusMessage>
      {!isAdmin && <StatusMessage>Only administrator accounts can create warehouse transfers.</StatusMessage>}

      <div className="invoice-layout">
        <div className="invoice-workspace">
          <section className="invoice-card">
            <div className="section-heading">
              <div>
                <div className="section-kicker">01 / Route</div>
                <h2>Where is the stock going?</h2>
              </div>
            </div>
            <div className="form-grid form-grid-3">
              <Field label="From warehouse" required error={serverErrors.source}>
                <select
                  id="trf-source-warehouse"
                  value={sourceWarehouseId}
                  onChange={(e) => setSourceWarehouseId(e.target.value)}
                >
                  {warehouses.map((wh) => (
                    <option key={wh.id} value={wh.id}>
                      {wh.name} ({wh.code})
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                label="To warehouse"
                required
                error={sameWarehouse ? 'Source and destination warehouses must be different.' : serverErrors.destination}
              >
                <select
                  id="trf-dest-warehouse"
                  value={destinationWarehouseId}
                  onChange={(e) => setDestinationWarehouseId(e.target.value)}
                >
                  {warehouses.map((wh) => (
                    <option key={wh.id} value={wh.id}>
                      {wh.name} ({wh.code})
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                label="Transfer date"
                required
                error={futureDate ? 'The transfer date cannot be in the future.' : serverErrors.date}
                className={futureDate ? 'input-warning' : ''}
              >
                <input
                  id="trf-effective-date"
                  type="date"
                  max={today()}
                  value={effectiveDate}
                  onChange={(e) => setEffectiveDate(e.target.value)}
                />
              </Field>
            </div>
          </section>

          <section className="invoice-card lines-card">
            <div className="section-heading">
              <div>
                <div className="section-kicker">02 / Items</div>
                <h2>What is moving?</h2>
              </div>
              <span className="line-count">
                {rows.length} product{rows.length === 1 ? '' : 's'}
              </span>
            </div>

            {rows.length > 0 && (
              <div className="invoice-lines">
                {rows.map((r, index) => (
                  <div className="invoice-line new-transfer-line" key={r.key}>
                    <div className="line-number">
                      <span className="line-field-title">#</span>
                      <span className="line-number-val">{String(index + 1).padStart(2, '0')}</span>
                    </div>
                    <div className="line-product">
                      <span className="line-field-title">Product</span>
                      <strong className="line-product-name">{r.product.name}</strong>
                      <span
                        className={`line-product-stock${r.short ? ' is-short' : ''}`}
                        data-testid={`source-stock-${r.product.id}`}
                      >
                        {r.loading
                          ? 'Checking stock...'
                          : r.hasSourceRecord
                          ? `${formatQuantityWithUnit(r.sourceStock, 'piece')} available in ${sourceName}`
                          : `No stock record in ${sourceName}`}
                      </span>
                    </div>
                    <label className="line-field">
                      <span className="line-field-title">Unit</span>
                      <select
                        value={r.unit}
                        onChange={(e) => updateLine(r.key, 'unit', e.target.value)}
                        aria-label={`Unit for ${r.product.name}`}
                      >
                        <option value="piece">Pieces</option>
                        {r.packSize ? <option value="master box">Master Box ({r.packSize} pcs)</option> : null}
                      </select>
                    </label>
                    <label className="line-field">
                      <span className="line-field-title">Qty</span>
                      <input
                        ref={(el) => {
                          qtyRefs.current[r.key] = el
                        }}
                        type="number"
                        step="0.001"
                        min="0.001"
                        inputMode="decimal"
                        placeholder={r.unit === 'master box' ? 'Boxes, e.g. 2' : 'Pieces, e.g. 12'}
                        value={r.quantity}
                        onChange={(e) => updateLine(r.key, 'quantity', e.target.value)}
                        onFocus={(e) => e.target.select?.()}
                        onKeyDown={(e) => {
                          // Enter jumps back to search for the next product instead of submitting.
                          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                            e.preventDefault()
                          } else if (e.key === 'Enter') {
                            e.preventDefault()
                            searchRef.current?.focus()
                          }
                        }}
                        aria-label={`Quantity for ${r.product.name}`}
                        aria-invalid={r.short ? 'true' : undefined}
                        className={`no-spinner${r.short ? ' input-warning' : ''}`}
                      />
                    </label>
                    <div className="line-field">
                      <span className="line-field-title">Pieces</span>
                      <div className="line-val-display">{formatQuantityWithUnit(r.baseQuantity, 'piece')}</div>
                    </div>
                    <div className="line-field">
                      <span className="line-field-title">Cost / pc</span>
                      <div className="line-val-display">{money(r.sourceWac)}</div>
                    </div>
                    <div className="line-field line-field-total">
                      <span className="line-field-title">Value</span>
                      <div className="line-val-display">
                        <strong>{money(r.value)}</strong>
                      </div>
                    </div>
                    <div className="line-field line-field-remove">
                      <span className="line-field-title">&nbsp;</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm remove-line"
                        onClick={() => removeLine(r.key)}
                        aria-label={`Remove ${r.product.name}`}
                        title="Remove product"
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                    {r.short && (
                      <div className="stock-warning">
                        Not enough stock: {r.baseQuantity} pcs requested, only {r.sourceStock} pcs available in{' '}
                        {sourceName}.
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className={`product-search${rows.length ? ' transfer-search-spaced' : ''}`}>
              <input
                id="trf-product-search"
                type="search"
                ref={searchRef}
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={rows.length ? 'Search to add another product...' : 'Search products by name to add...'}
                aria-label="Add product"
                autoComplete="off"
              />
              {productSearch && (
                <div className="suggestion-list product-suggestions" role="listbox">
                  {productBusy && !productResults.length && <div className="suggestion-empty">Searching...</div>}
                  {productResults.map((p, i) => {
                    const box = masterBoxSize(p)
                    const added = lines.some((l) => l.product.id === p.id)
                    return (
                      <button
                        type="button"
                        key={p.id}
                        role="option"
                        aria-selected={i === activeSuggestion}
                        className={i === activeSuggestion ? 'active-suggestion' : ''}
                        onClick={() => addProduct(p)}
                        onMouseEnter={() => setActiveSuggestion(i)}
                      >
                        <strong>{p.name}</strong>
                        <span>
                          {p.sku ? `${p.sku} · ` : ''}MRP {money(p.mrp)}
                          {box ? ` · M.Box ${box}` : ''}
                          {added ? ' · already added' : ''}
                        </span>
                      </button>
                    )
                  })}
                  {!productBusy && !productResults.length && <div className="suggestion-empty">No matching product</div>}
                </div>
              )}
            </div>
          </section>

          <section className="invoice-card">
            <div className="section-heading">
              <div>
                <div className="section-kicker">03 / Reason</div>
                <h2>Why is it moving?</h2>
              </div>
            </div>
            <div className="form-grid form-grid-2">
              <Field label="Reason" required error={serverErrors.reason}>
                <select id="trf-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
                  {REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                label="Note"
                required={reason === 'Other'}
                error={otherNeedsNote ? 'A note is required when the reason is Other.' : serverErrors.note}
                className={otherNeedsNote ? 'input-warning' : ''}
              >
                <input
                  id="trf-note"
                  type="text"
                  placeholder={reason === 'Other' ? 'Explain the reason' : 'Optional reference notes, e.g. Van 1 restock'}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </Field>
            </div>
          </section>
        </div>

        <aside className="invoice-summary">
          <div className="summary-label">Transfer summary</div>
          <div className="summary-customer">
            {sourceName} → {destinationName}
            <span>{reason}</span>
          </div>
          <div className="summary-rows">
            <div>
              <span>Products</span>
              <strong>{rows.length}</strong>
            </div>
            <div>
              <span>Total pieces</span>
              <strong data-testid="trf-total-pieces">{formatQuantityWithUnit(totalPieces, 'piece')}</strong>
            </div>
          </div>
          <div className="grand-total">
            <span>Transfer value</span>
            <strong data-testid="trf-total-value">{money(totalValue)}</strong>
          </div>
          {shortRows.length > 0 && (
            <p className="summary-note stock-summary-warning">
              Not enough stock in {sourceName} for {shortRows.map((r) => r.product.name).join(', ')}.
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary submit-invoice"
            onClick={handleSubmit}
            disabled={!canSubmit}
            aria-busy={submitting || undefined}
          >
            <Icon name="truck" size={16} /> {submitting
              ? 'Transferring...'
              : `Execute transfer${rows.length > 1 ? ` (${rows.length} products)` : ''}`}
          </button>
          <p className="summary-note">
            Each product leaves {sourceName} at its current average cost and arrives in {destinationName} at the same
            cost, so company stock and value do not change. If any product is short, nothing moves.
          </p>
        </aside>
      </div>
    </section>
  )
}
