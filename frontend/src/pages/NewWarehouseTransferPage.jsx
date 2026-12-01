import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { useToast } from '../components/Toast'
import { fetchProductInventory } from '../api/inventory'
import { fetchWarehouses, searchPurchaseProducts } from '../api/purchases'
import { createTransfer, fetchNextTransferNumber } from '../api/transfers'
import StatusMessage from '../components/StatusMessage'
import { useAuth } from '../context/AuthContext'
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
  const toast = useToast()
  // Blocking errors: prominent toast first, inline message kept as a fallback.
  function showError(message) { setError(message); toast.error(message) }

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

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!canSubmit) return

    setSubmitting(true)
    setError('')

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
      navigate(`/inventory/transfers/${result.id}`)
    } catch (err) {
      showError(apiErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const sourceName = warehouses.find((w) => String(w.id) === String(sourceWarehouseId))?.name || 'source'

  return (
    <section className="page-section">
      <header className="page-header">
        <div>
          <p className="eyebrow">
            <Link to="/inventory/transfers" style={{ color: '#4a6b57', textDecoration: 'none' }}>
              ← Warehouse Transfers
            </Link>
          </p>
          <h1>New Warehouse Transfer</h1>
          <p className="page-subtitle">
            Move one or many products between warehouses in a single transfer, without altering total company
            inventory valuation.
          </p>
        </div>
      </header>

      <StatusMessage>{error}</StatusMessage>

      {!isAdmin && (
        <div className="status-message error" style={{ marginBottom: '16px' }}>
          Only administrator accounts are authorized to initiate warehouse transfers.
        </div>
      )}

      {/* Concept clarity callout banner */}
      <div
        style={{
          background: '#f2f6f3',
          border: '1px solid #cad8cf',
          borderRadius: '8px',
          padding: '14px 18px',
          marginBottom: '20px',
          display: 'flex',
          gap: '14px',
          alignItems: 'center',
        }}
      >
        <div style={{ fontSize: '24px' }}>🔄</div>
        <div style={{ fontSize: '13px', color: '#274b38', lineHeight: 1.5 }}>
          <strong>Zero Net Valuation Change:</strong> Each product leaves the source warehouse at its current
          weighted average cost (WAC) and enters the destination warehouse at the exact same cost basis. If any
          product is short, nothing is moved.
        </div>
      </div>

      <form onSubmit={handleSubmit} className="form-card" style={{ maxWidth: '980px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
          {/* Transfer Reference & Date */}
          <div>
            <label htmlFor="preview-trf-number">Transfer # (Auto-assigned)</label>
            <input
              id="preview-trf-number"
              type="text"
              readOnly
              value={nextNumber || 'TRF/YY-YY/XXXXXX'}
              style={{ backgroundColor: '#f5f5f5', color: '#555', cursor: 'not-allowed' }}
            />
          </div>
          <div>
            <label htmlFor="trf-effective-date">Effective Date *</label>
            <input
              id="trf-effective-date"
              type="date"
              max={today()}
              value={effectiveDate}
              onChange={(e) => setEffectiveDate(e.target.value)}
              required
            />
            {futureDate && (
              <p style={{ color: '#c53030', fontSize: '11px', margin: '4px 0 0' }}>
                Effective date cannot be in the future.
              </p>
            )}
          </div>
        </div>

        {/* Warehouses Selection */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr auto 1fr',
            gap: '12px',
            alignItems: 'center',
            marginTop: '16px',
            padding: '16px',
            backgroundColor: '#fafcfa',
            borderRadius: '8px',
            border: '1px solid #e1e8e3',
          }}
        >
          <div>
            <label htmlFor="trf-source-warehouse" style={{ fontWeight: 600, color: '#912018' }}>
              Source Warehouse (Stock Out) *
            </label>
            <select
              id="trf-source-warehouse"
              value={sourceWarehouseId}
              onChange={(e) => setSourceWarehouseId(e.target.value)}
              required
            >
              {warehouses.map((wh) => (
                <option key={wh.id} value={wh.id}>
                  {wh.name} ({wh.code})
                </option>
              ))}
            </select>
          </div>

          <div style={{ textAlign: 'center', fontSize: '20px', color: '#274b38', paddingTop: '16px' }}>
            ➔
          </div>

          <div>
            <label htmlFor="trf-dest-warehouse" style={{ fontWeight: 600, color: '#027a48' }}>
              Destination Warehouse (Stock In) *
            </label>
            <select
              id="trf-dest-warehouse"
              value={destinationWarehouseId}
              onChange={(e) => setDestinationWarehouseId(e.target.value)}
              required
            >
              {warehouses.map((wh) => (
                <option key={wh.id} value={wh.id}>
                  {wh.name} ({wh.code})
                </option>
              ))}
            </select>
          </div>
        </div>

        {sameWarehouse && (
          <div style={{ color: '#c53030', fontSize: '12px', marginTop: '6px', fontWeight: 600 }}>
            Source and destination warehouses must be different.
          </div>
        )}

        {/* Product rows */}
        <div style={{ marginTop: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <h2 style={{ fontSize: '1.05em', margin: 0 }}>Products to transfer</h2>
            <span style={{ fontSize: '12px', color: '#55695e' }}>
              {rows.length} product{rows.length === 1 ? '' : 's'}
            </span>
          </div>

          {rows.length > 0 && (
            <div className="table-scroll" style={{ marginTop: '8px' }}>
              <table aria-label="Transfer lines">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Product</th>
                    <th>Unit</th>
                    <th style={{ textAlign: 'right' }}>Qty</th>
                    <th style={{ textAlign: 'right' }}>Pieces</th>
                    <th style={{ textAlign: 'right' }}>Cost / Pc</th>
                    <th style={{ textAlign: 'right' }}>Value</th>
                    <th aria-label="Remove" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, index) => (
                    <tr key={r.key}>
                      <td>{String(index + 1).padStart(2, '0')}</td>
                      <td style={{ minWidth: '200px' }}>
                        <strong>{r.product.name}</strong>
                        <span
                          style={{ display: 'block', fontSize: '11px', color: r.short ? '#c53030' : '#687e71' }}
                          data-testid={`source-stock-${r.product.id}`}
                        >
                          {r.loading
                            ? 'Checking stock...'
                            : r.hasSourceRecord
                            ? `${formatQuantityWithUnit(r.sourceStock, 'piece')} available in ${sourceName}`
                            : `No stock record in ${sourceName}`}
                        </span>
                        {r.short && (
                          <span style={{ display: 'block', fontSize: '11px', color: '#c53030', fontWeight: 600 }}>
                            Not enough stock: {r.baseQuantity} pcs requested, only {r.sourceStock} pcs available.
                          </span>
                        )}
                      </td>
                      <td>
                        <select
                          value={r.unit}
                          onChange={(e) => updateLine(r.key, 'unit', e.target.value)}
                          aria-label={`Unit for ${r.product.name}`}
                        >
                          <option value="piece">Piece</option>
                          {r.packSize ? <option value="master box">Master Box ({r.packSize} pcs)</option> : null}
                        </select>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <input
                          ref={(el) => {
                            qtyRefs.current[r.key] = el
                          }}
                          type="number"
                          step="0.001"
                          min="0.001"
                          placeholder="0"
                          value={r.quantity}
                          onChange={(e) => updateLine(r.key, 'quantity', e.target.value)}
                          onKeyDown={(e) => {
                            // Enter jumps back to search for the next product instead of submitting.
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              searchRef.current?.focus()
                            }
                          }}
                          aria-label={`Quantity for ${r.product.name}`}
                          style={{ width: '90px', textAlign: 'right' }}
                          className={r.short ? 'input-warning' : ''}
                        />
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>
                        {formatQuantityWithUnit(r.baseQuantity, 'piece')}
                      </td>
                      <td style={{ textAlign: 'right' }}>{money(r.sourceWac)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{money(r.value)}</td>
                      <td>
                        <button
                          type="button"
                          className="quiet-button"
                          onClick={() => removeLine(r.key)}
                          aria-label={`Remove ${r.product.name}`}
                          title="Remove product"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Product search: adds a row */}
          <div style={{ marginTop: '12px', position: 'relative' }}>
            <label htmlFor="trf-product-search">Add product</label>
            <input
              id="trf-product-search"
              ref={searchRef}
              type="text"
              placeholder={rows.length ? 'Search to add another product...' : 'Type to search product catalogue...'}
              value={productSearch}
              onChange={(e) => setProductSearch(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              autoComplete="off"
            />
            {productResults.length > 0 && (
              <div
                role="listbox"
                style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  right: 0,
                  backgroundColor: '#fff',
                  border: '1px solid #cbd5cd',
                  borderRadius: '6px',
                  zIndex: 50,
                  maxHeight: '220px',
                  overflowY: 'auto',
                  boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)',
                }}
              >
                {productResults.map((p, i) => (
                  <div
                    key={p.id}
                    role="option"
                    aria-selected={i === activeSuggestion}
                    onClick={() => addProduct(p)}
                    onMouseEnter={() => setActiveSuggestion(i)}
                    style={{
                      padding: '8px 12px',
                      cursor: 'pointer',
                      borderBottom: '1px solid #f0f0f0',
                      backgroundColor: i === activeSuggestion ? '#f4f7f4' : 'transparent',
                    }}
                  >
                    <div style={{ fontWeight: 600, color: '#1e382b' }}>{p.name}</div>
                    <div style={{ fontSize: '11px', color: '#667d70' }}>
                      SKU: {p.sku || '—'} · MRP: {money(p.mrp)}
                      {masterBoxSize(p) ? ` · Master Box: ${masterBoxSize(p)} pcs` : ''}
                      {lines.some((l) => l.product.id === p.id) ? ' · already added' : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {productBusy && (
              <span style={{ fontSize: '11px', color: '#687e71', marginTop: '4px', display: 'block' }}>
                Searching catalogue...
              </span>
            )}
          </div>
        </div>

        {/* Totals */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: '16px',
            marginTop: '16px',
            padding: '14px 16px',
            backgroundColor: '#f7faf8',
            borderRadius: '6px',
            border: '1px solid #d9e3dc',
          }}
        >
          <div>
            <label style={{ fontSize: '12px', color: '#55695e' }}>Products</label>
            <div style={{ fontSize: '16px', fontWeight: 700, color: '#1e382b', marginTop: '4px' }}>{rows.length}</div>
          </div>
          <div>
            <label style={{ fontSize: '12px', color: '#55695e' }}>Total Pieces</label>
            <div style={{ fontSize: '16px', fontWeight: 700, color: '#1e382b', marginTop: '4px' }} data-testid="trf-total-pieces">
              {formatQuantityWithUnit(totalPieces, 'piece')}
            </div>
          </div>
          <div>
            <label style={{ fontSize: '12px', color: '#55695e' }}>Transfer Value</label>
            <div style={{ fontSize: '16px', fontWeight: 700, color: '#1e382b', marginTop: '4px' }} data-testid="trf-total-value">
              {money(totalValue)}
            </div>
            <span style={{ fontSize: '11px', color: '#6b8273' }}>
              At each product&apos;s source WAC; snapshot taken when the transfer is saved
            </span>
          </div>
        </div>

        {shortRows.length > 0 && (
          <div style={{ color: '#c53030', fontSize: '12px', marginTop: '8px', fontWeight: 600 }}>
            Not enough stock in {sourceName} for {shortRows.map((r) => r.product.name).join(', ')}.
          </div>
        )}

        {/* Reason & Notes */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: '16px',
            marginTop: '16px',
          }}
        >
          <div>
            <label htmlFor="trf-reason">Reason for Transfer *</label>
            <select
              id="trf-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
            >
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="trf-note">Note {reason === 'Other' ? '*' : '(Optional)'}</label>
            <input
              id="trf-note"
              type="text"
              placeholder={reason === 'Other' ? 'Mandatory explanation for Other' : 'Additional operational notes'}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              required={reason === 'Other'}
            />
            {otherNeedsNote && (
              <span style={{ color: '#c53030', fontSize: '11px', display: 'block', marginTop: '4px' }}>
                A note is mandatory when selecting reason &quot;Other&quot;.
              </span>
            )}
          </div>
        </div>

        <div style={{ marginTop: '24px', display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
          <Link to="/inventory/transfers" className="quiet-button" style={{ border: '1px solid #cbd5cd' }}>
            Cancel
          </Link>
          <button
            type="submit"
            className="primary-button"
            disabled={!canSubmit}
            style={{ minWidth: '140px' }}
          >
            {submitting
              ? 'Transferring...'
              : `Execute Transfer${rows.length > 1 ? ` (${rows.length} products)` : ''}`}
          </button>
        </div>
      </form>
    </section>
  )
}
