import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchCustomer, fetchCustomerMRPPricing, fetchCustomers, rows } from '../api/customers'
import { fetchProducts } from '../api/inventory'
import { createInvoice, fetchBillingSettings } from '../api/invoices'
import StatusMessage from '../components/StatusMessage'
import UnsavedChangesDialog from '../components/UnsavedChangesDialog'
import CreditRiskHint from '../components/analytics/credit-risk/CreditRiskHint'
import { useToast } from '../components/Toast'
import { useUnsavedChanges } from '../hooks/useUnsavedChanges'
import { formatStockWithBoxes, invoiceLabel, variantSummary } from '../utils/format'
import {
  applyCustomerRates,
  calculateLine,
  customerRateFor,
  invoiceTotals,
  lineItemsPayload,
  newInvoiceLine,
  pricingMapFrom,
} from '../utils/invoiceLines'
import { sortProductsByMrpForSameName } from '../utils/productSearch'
import { formatRoundOff, roundOffInvoiceTotal } from '../utils/roundOff'
import { CloseIcon, MinusIcon, PlusIcon, SearchIcon } from './icons'
import { money } from './ui'

const WALK_IN = { id: null, name: 'Walk-in (no account)', customer_type: 'B2C' }

// New order on a phone: search a product, tap to add (tap again for +1),
// set quantity and rate, pick the customer, post. Same endpoints, payload
// and line arithmetic as the desktop New Invoice page; the server computes
// the final GST and totals.
export default function MobileNewOrder() {
  const [searchParams] = useSearchParams()
  const toast = useToast()
  const searchRef = useRef(null)
  const isSubmittedRef = useRef(false)

  const [productQuery, setProductQuery] = useState('')
  const [productResults, setProductResults] = useState([])
  const [productBusy, setProductBusy] = useState(false)
  const [lines, setLines] = useState([])
  const [lastAdded, setLastAdded] = useState('')

  const [customer, setCustomer] = useState(WALK_IN)
  const [pricingMap, setPricingMap] = useState({})
  const [pickingCustomer, setPickingCustomer] = useState(false)
  const [customerQuery, setCustomerQuery] = useState('')
  const [customerResults, setCustomerResults] = useState([])

  const [paymentType, setPaymentType] = useState('cash')
  const [taxMode, setTaxMode] = useState('exclusive')
  const [roundOffEnabled, setRoundOffEnabled] = useState(false)
  const [error, setError] = useState('')
  const [posting, setPosting] = useState(false)
  const [posted, setPosted] = useState(null)

  function showError(message) { setError(message); toast.error(message) }

  useEffect(() => {
    let active = true
    fetchBillingSettings()
      .then((settings) => { if (active) setRoundOffEnabled(Boolean(settings?.round_off_invoice_total)) })
      .catch(() => {})
    return () => { active = false }
  }, [])

  // /invoices/new?customer=12 (from a customer's card) starts with that customer.
  const presetCustomer = searchParams.get('customer')
  useEffect(() => {
    if (!presetCustomer) return undefined
    let active = true
    fetchCustomer(presetCustomer)
      .then((data) => { if (active && data?.is_active !== false) setCustomer(data) })
      .catch(() => {})
    return () => { active = false }
  }, [presetCustomer])

  // Product search (debounced, active products, same-name MRPs ascending).
  useEffect(() => {
    const query = productQuery.trim()
    if (!query) { setProductResults([]); setProductBusy(false); return undefined }
    let cancelled = false
    setProductBusy(true)
    const timer = setTimeout(() => {
      fetchProducts({ search: query, is_active: 'true' })
        .then((data) => { if (!cancelled) setProductResults(sortProductsByMrpForSameName(rows(data)).slice(0, 8)) })
        .catch(() => { if (!cancelled) setProductResults([]) })
        .finally(() => { if (!cancelled) setProductBusy(false) })
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [productQuery])

  useEffect(() => {
    if (!pickingCustomer) return undefined
    let cancelled = false
    const timer = setTimeout(() => {
      fetchCustomers({ search: customerQuery.trim(), isActive: 'true' })
        .then((data) => { if (!cancelled) setCustomerResults(rows(data).slice(0, 8)) })
        .catch(() => { if (!cancelled) setCustomerResults([]) })
    }, customerQuery ? 300 : 0)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [customerQuery, pickingCustomer])

  // A customer with MRP-wise rates re-prices the lines whose rate was not typed.
  useEffect(() => {
    if (!customer.id) { setPricingMap({}); setPaymentType('cash'); return undefined }
    let active = true
    fetchCustomerMRPPricing(customer.id)
      .then((data) => {
        if (!active) return
        const map = pricingMapFrom(data)
        setPricingMap(map)
        setLines((current) => applyCustomerRates(current, map))
      })
      .catch(() => { if (active) setPricingMap({}) })
    return () => { active = false }
  }, [customer])

  const totals = useMemo(() => invoiceTotals(lines, taxMode), [lines, taxMode])
  const rounded = roundOffInvoiceTotal(totals.total, roundOffEnabled)
  const grandTotal = roundOffEnabled ? rounded.total : totals.total
  const itemCount = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0)

  function addProduct(product) {
    const existing = lines.find((line) => line.product === product.id)
    if (existing) {
      setLines(lines.map((line) => (line.key === existing.key ? { ...line, quantity: Number(line.quantity || 0) + 1 } : line)))
    } else {
      const rate = customer.id ? customerRateFor(product, pricingMap) : null
      setLines([...lines, newInvoiceLine(product, rate)])
    }
    setLastAdded(product.name)
    setProductQuery('')
    setProductResults([])
    searchRef.current?.focus()
  }

  function updateLine(key, changes) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...changes } : line)))
  }

  function stepQuantity(line, delta) {
    const next = Math.max(1, (Number(line.quantity) || 0) + delta)
    updateLine(line.key, { quantity: next })
  }

  function removeLine(key) {
    setLines((current) => current.filter((line) => line.key !== key))
  }

  function chooseCustomer(value) {
    setCustomer(value)
    setPickingCustomer(false)
    setCustomerQuery('')
  }

  function payload() {
    return {
      customer: customer.id,
      payment_type: customer.id ? paymentType : 'cash',
      tax_mode: taxMode,
      place_of_supply: customer.id ? customer.state_code || '' : '',
      notes: '',
      line_items: lineItemsPayload(lines),
    }
  }

  function validationError() {
    if (!lines.length) return 'Add at least one product before posting the order.'
    const noQty = lines.find((line) => !(Number(line.quantity) > 0))
    if (noQty) return `Enter a quantity for ${noQty.productData.name}.`
    const noRate = lines.find((line) => !(Number(line.rate_charged) > 0))
    if (noRate) return `Enter a rate for ${noRate.productData.name}.`
    return ''
  }

  async function submit(asDraft = false) {
    if (posting) return
    setError('')
    const problem = validationError()
    if (problem) { showError(problem); return }
    setPosting(true)
    try {
      const data = await createInvoice(payload(), { draft: asDraft })
      isSubmittedRef.current = true
      setPosted({ ...data, asDraft })
    } catch (err) {
      showError(apiErrorMessage(err))
    } finally {
      setPosting(false)
    }
  }

  function startNextOrder() {
    isSubmittedRef.current = false
    setPosted(null)
    setLines([])
    setCustomer(WALK_IN)
    setPaymentType('cash')
    setTaxMode('exclusive')
    setLastAdded('')
    setError('')
    setTimeout(() => searchRef.current?.focus(), 0)
  }

  const isDirty = !posted && (lines.length > 0 || customer.id !== null)
  const unsavedChanges = useUnsavedChanges({
    isDirty,
    isSubmittedRef,
    onSaveDraft: async () => {
      try {
        await createInvoice(payload(), { draft: true })
      } catch (err) {
        throw new Error(apiErrorMessage(err))
      }
      isSubmittedRef.current = true
      return true
    },
  })

  if (posted) {
    return <section className="m-screen">
      <div className="m-success" role="status">
        <p className="m-eyebrow">{posted.asDraft ? 'Draft saved' : 'Order posted'}</p>
        <h1>{invoiceLabel(posted)}</h1>
        <p className="m-success-total">{money(posted.total_amount ?? grandTotal)}</p>
        <p className="m-note">{posted.customer_name_snapshot || (customer.id ? customer.name : 'Walk-in sale')}</p>
        <div className="m-stack">
          <button type="button" className="m-btn m-btn-primary m-btn-block m-btn-lg" onClick={startNextOrder}>Start next order</button>
          <Link to={`/invoices/${posted.id}`} className="m-btn m-btn-block m-btn-lg">View invoice</Link>
        </div>
      </div>
    </section>
  }

  return <section className="m-screen m-order">
    <header className="m-screen-head">
      <div><p className="m-eyebrow">Billing</p><h1>New order</h1></div>
    </header>
    <StatusMessage>{error}</StatusMessage>

    <div className="m-order-search">
      <label className="m-search">
        <SearchIcon />
        <input
          ref={searchRef}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          value={productQuery}
          onChange={(e) => setProductQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && productResults[0]) { e.preventDefault(); addProduct(productResults[0]) } }}
          placeholder="Search product, SKU or brand"
          aria-label="Search products"
        />
      </label>
      {productQuery.trim() && <ul className="m-results" aria-label="Product results">
        {productBusy && !productResults.length && <li className="m-results-note">Searching…</li>}
        {!productBusy && !productResults.length && <li className="m-results-note">No products match “{productQuery.trim()}”.</li>}
        {productResults.map((product) => {
          const inCart = lines.find((line) => line.product === product.id)
          return <li key={product.id}>
            <button type="button" className="m-result" onClick={() => addProduct(product)} aria-label={`Add ${product.name}`}>
              <span className="m-result-main">
                <span className="m-card-title">{product.name}</span>
                <span className="m-card-sub">{variantSummary(product)}</span>
                <span className="m-card-sub">In stock: {formatStockWithBoxes(product.current_stock, product)}</span>
              </span>
              <span className="m-result-add">{inCart ? `+1 (${inCart.quantity})` : <PlusIcon />}</span>
            </button>
          </li>
        })}
      </ul>}
      <p className="m-sr" aria-live="polite">{lastAdded ? `Added ${lastAdded}` : ''}</p>
    </div>

    <div className="m-panel">
      <div className="m-panel-row">
        <div>
          <span className="m-field-label">Customer</span>
          <strong className="m-customer-name">{customer.id ? customer.name : 'Walk-in sale'}</strong>
          {customer.id && Number(customer.outstanding_balance) > 0 && <span className="m-card-sub">Owes {money(customer.outstanding_balance)}</span>}
        </div>
        <button type="button" className="m-btn" onClick={() => setPickingCustomer(true)}>{customer.id ? 'Change' : 'Choose'}</button>
      </div>
      <div className="m-segment-row">
        <div className="m-segment" role="group" aria-label="Payment">
          <button type="button" className={paymentType === 'cash' ? 'selected' : ''} aria-pressed={paymentType === 'cash'} onClick={() => setPaymentType('cash')}>Cash</button>
          <button type="button" className={paymentType === 'credit' ? 'selected' : ''} aria-pressed={paymentType === 'credit'} onClick={() => setPaymentType('credit')} disabled={!customer.id}>Credit</button>
        </div>
        <div className="m-segment" role="group" aria-label="GST">
          <button type="button" className={taxMode === 'exclusive' ? 'selected' : ''} aria-pressed={taxMode === 'exclusive'} onClick={() => setTaxMode('exclusive')}>+ GST</button>
          <button type="button" className={taxMode === 'inclusive' ? 'selected' : ''} aria-pressed={taxMode === 'inclusive'} onClick={() => setTaxMode('inclusive')}>Incl. GST</button>
        </div>
      </div>
      {!customer.id && <p className="m-note">Walk-in sales are cash only.</p>}
      <CreditRiskHint customerId={customer.id} active={Boolean(customer.id) && paymentType === 'credit'} />
    </div>

    {lines.length === 0 ? <div className="m-empty">Search above and tap a product to add it.</div> : <ul className="m-lines" aria-label="Order lines">
      {lines.map((line) => {
        const amount = calculateLine(line, taxMode)
        const name = line.productData.name
        return <li key={line.key} className="m-line">
          <div className="m-line-head">
            <span>
              <span className="m-card-title">{name}</span>
              <span className="m-card-sub">{variantSummary(line.productData)}</span>
            </span>
            <button type="button" className="m-icon-button m-line-remove" aria-label={`Remove ${name}`} onClick={() => removeLine(line.key)}><CloseIcon /></button>
          </div>
          <div className="m-line-controls">
            <div className="m-stepper">
              <button type="button" aria-label={`Decrease quantity of ${name}`} onClick={() => stepQuantity(line, -1)} disabled={Number(line.quantity) <= 1}><MinusIcon /></button>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                value={line.quantity}
                onChange={(e) => updateLine(line.key, { quantity: e.target.value })}
                onFocus={(e) => e.target.select()}
                aria-label={`Quantity of ${name}`}
              />
              <button type="button" aria-label={`Increase quantity of ${name}`} onClick={() => stepQuantity(line, 1)}><PlusIcon /></button>
            </div>
            <label className="m-rate">
              <span>₹/pc</span>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={line.rate_charged}
                onChange={(e) => updateLine(line.key, { rate_charged: e.target.value, isManualRate: true })}
                onFocus={(e) => e.target.select()}
                placeholder="Rate"
                aria-label={`Rate per piece for ${name}`}
              />
            </label>
          </div>
          <div className="m-line-foot">
            <span className={line.hasCustomerPrice && !line.isManualRate ? 'm-hint m-hint-ok' : line.isManualRate ? 'm-hint' : 'm-hint m-hint-warn'}>
              {line.hasCustomerPrice && !line.isManualRate ? 'Customer MRP rate' : line.isManualRate ? 'Rate entered' : 'No MRP rate set: enter rate'}
              {' · '}GST {Number(line.tax_rate)}%
            </span>
            <strong className="m-amount">{money(amount.total)}</strong>
          </div>
        </li>
      })}
    </ul>}

    {lines.length > 0 && <dl className="m-totals">
      <div><dt>Taxable value</dt><dd>{money(totals.taxable)}</dd></div>
      <div><dt>GST</dt><dd>{money(totals.tax)}</dd></div>
      {roundOffEnabled && <div><dt>Round off</dt><dd>{formatRoundOff(rounded.roundOff)}</dd></div>}
      <div className="m-totals-grand"><dt>Total (estimate)</dt><dd data-testid="order-total">{money(grandTotal)}</dd></div>
    </dl>}
    {lines.length > 0 && <button type="button" className="m-btn m-btn-block" onClick={() => submit(true)} disabled={posting}>Save as draft</button>}

    <div className="m-checkout">
      <div className="m-checkout-sum">
        <span>{lines.length} item{lines.length === 1 ? '' : 's'} · {itemCount.toLocaleString('en-IN')} pcs</span>
        <strong>{money(grandTotal)}</strong>
      </div>
      <button type="button" className="m-btn m-btn-primary m-btn-lg" onClick={() => submit(false)} disabled={posting || !lines.length}>
        {posting ? 'Posting…' : 'Post invoice'}
      </button>
    </div>

    {pickingCustomer && <div className="m-sheet-backdrop" onClick={() => setPickingCustomer(false)}>
      <div className="m-sheet" role="dialog" aria-modal="true" aria-label="Choose customer" onClick={(e) => e.stopPropagation()}>
        <div className="m-sheet-head">
          <h2>Choose customer</h2>
          <button type="button" className="m-icon-button" aria-label="Close" onClick={() => setPickingCustomer(false)}><CloseIcon /></button>
        </div>
        <label className="m-search">
          <SearchIcon />
          <input type="search" autoComplete="off" value={customerQuery} onChange={(e) => setCustomerQuery(e.target.value)} placeholder="Customer name or phone" aria-label="Search customers" autoFocus />
        </label>
        <ul className="m-list m-sheet-list">
          <li><button type="button" className="m-card m-card-row m-card-button" onClick={() => chooseCustomer(WALK_IN)}>
            <span className="m-card-title">Walk-in (no account)</span>{!customer.id && <span className="m-pill">Selected</span>}
          </button></li>
          {customerResults.map((row) => <li key={row.id}><button type="button" className="m-card m-card-row m-card-button" onClick={() => chooseCustomer(row)}>
            <span><span className="m-card-title">{row.name}</span>{row.contact_info && <span className="m-card-sub">{row.contact_info}</span>}</span>
            {Number(row.outstanding_balance) > 0 ? <span className="m-pill m-pill-warn">{money(row.outstanding_balance)}</span> : customer.id === row.id ? <span className="m-pill">Selected</span> : null}
          </button></li>)}
        </ul>
      </div>
    </div>}

    <UnsavedChangesDialog
      isOpen={unsavedChanges.isOpen}
      title="Unsaved order"
      message="This order has not been posted. What would you like to do before leaving?"
      isSaving={unsavedChanges.isSaving}
      error={unsavedChanges.saveError}
      onSaveDraft={unsavedChanges.handleSaveDraft}
      onLeaveWithoutSaving={unsavedChanges.handleLeaveWithoutSaving}
      onCancel={unsavedChanges.handleCancel}
    />
  </section>
}
