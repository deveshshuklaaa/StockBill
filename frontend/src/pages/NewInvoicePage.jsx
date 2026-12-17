import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import api, { apiErrorMessage } from '../api/client'
import { useToast } from '../components/Toast'
import { fetchCustomerMRPPricing } from '../api/customers'
import { amendInvoice, fetchBillingSettings, fetchInvoice, postInvoice, updateDraftInvoice } from '../api/invoices'
import { fetchProductInventory } from '../api/inventory'
import { fetchWarehouses } from '../api/warehouses'
import { availableInWarehouse, isMainWarehouse, saleSourceOptions } from '../utils/warehouses'
import StatusMessage from '../components/StatusMessage'
import { Field, Icon, PageHeader, Spinner } from '../components/ui'
import UnsavedChangesDialog from '../components/UnsavedChangesDialog'
import CreditRiskHint from '../components/analytics/credit-risk/CreditRiskHint'
import { useUnsavedChanges } from '../hooks/useUnsavedChanges'
import { gstinMatchesState, nonNegativeNumber, positiveNumber, stateCode } from '../utils/validators'
import { formatNetWeight, formatQuantityWithUnit, formatStockWithBoxes, masterBoxSize } from '../utils/format'
import { sortProductsByMrpForSameName } from '../utils/productSearch'
import { formatRoundOff, roundOffInvoiceTotal } from '../utils/roundOff'
import { applyCustomerRates, calculateLine, customerRateFor, invoiceTotals, lineItemsPayload, newInvoiceLine, pricingMapFrom } from '../utils/invoiceLines'

const WALK_IN = { id: null, name: 'Walk-in (no account)', customer_type: 'B2C' }

function rows(data) {
  return Array.isArray(data) ? data : data?.results || []
}

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
}

function variantSummary(product) {
  const parts = []
  const weight = formatNetWeight(product?.attributes?.net_weight)
  if (weight) parts.push(weight)
  if (product.mrp != null) parts.push(`MRP ₹${Number(product.mrp).toFixed(2)}`)
  if (product.sku) parts.push(`SKU: ${product.sku}`)
  if (product.category_name) parts.push(product.category_name)
  return parts.join(' · ')
}

function makeInvoiceSnapshot({ customer, paymentType, taxMode, placeOfSupply, notes, lines, amendReason, sourceWarehouse }) {
  return JSON.stringify({
    customerId: customer?.id ?? null,
    sourceWarehouse: sourceWarehouse || '',
    paymentType,
    taxMode,
    placeOfSupply: placeOfSupply || '',
    notes: notes || '',
    amendReason: amendReason || '',
    lines: (lines || []).map((l) => ({
      product: l.product,
      quantity: Number(l.quantity),
      salesUnit: l.salesUnit,
      conversionFactor: Number(l.conversionFactor),
      rate_charged: Number(l.rate_charged),
      discount_amount: Number(l.discount_amount || 0),
    })),
  })
}

export default function NewInvoicePage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const editDraftId = searchParams.get('edit')   // ?edit=<draftId>  → edit DRAFT
  const amendId     = searchParams.get('amend')  // ?amend=<id>      → correct POSTED

  const isEditMode  = Boolean(editDraftId)
  const isAmendMode = Boolean(amendId)

  const productSearchInputRef = useRef(null)
  const rowRefs = useRef({})
  const pendingFocusRef = useRef(null)
  const isSubmittedRef = useRef(false)
  const [initialSnapshot, setInitialSnapshot] = useState(null)
  const [isSubmitted, setIsSubmitted] = useState(false)

  const [customers, setCustomers] = useState([])
  const [customerSearch, setCustomerSearch] = useState('')
  const [productSearch, setProductSearch] = useState('')
  const [productResults, setProductResults] = useState([])
  const [productBusy, setProductBusy] = useState(false)
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(0)
  const [customer, setCustomer] = useState(WALK_IN)
  const [paymentType, setPaymentType] = useState('cash')
  const [taxMode, setTaxMode] = useState('exclusive')
  const [placeOfSupply, setPlaceOfSupply] = useState('')
  const [notes, setNotes] = useState('')
  // '' = default Main warehouse; otherwise a warehouse id (string).
  const [sourceWarehouse, setSourceWarehouse] = useState('')
  const [initialSourceWarehouse, setInitialSourceWarehouse] = useState('')
  const [loadedSourceName, setLoadedSourceName] = useState('')
  const [warehouses, setWarehouses] = useState([])
  // Per-product warehouse balances for the "available" hint, keyed by product id.
  const [balancesByProduct, setBalancesByProduct] = useState({})
  const requestedBalancesRef = useRef(new Set())

  const [balance, setBalance] = useState(null)
  const [customerPricingMap, setCustomerPricingMap] = useState({})
  const [lines, setLines] = useState([])
  const [error, setError] = useState('')
  const toast = useToast()
  // Blocking errors: prominent toast first, inline message kept as a fallback.
  function showError(message) { setError(message); toast.error(message) }
  const [placeError, setPlaceError] = useState('')
  const [amendError, setAmendError] = useState('')
  // Per-line field errors keyed `${lineKey}:${field}` (field = qty | rate | disc).
  const [lineErrors, setLineErrors] = useState({})
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [posting, setPosting] = useState(false)
  // Business Profile round-off switch, for the preview only (the server
  // fixes the real round-off when the invoice is posted).
  const [roundOffEnabled, setRoundOffEnabled] = useState(false)

  // Amendment-only
  const [amendReason, setAmendReason] = useState('')
  const [originalInvoice, setOriginalInvoice] = useState(null)

  useEffect(() => {
    let active = true
    fetchBillingSettings()
      .then((settings) => { if (active) setRoundOffEnabled(Boolean(settings?.round_off_invoice_total)) })
      .catch(() => { if (active) setRoundOffEnabled(false) })
    return () => { active = false }
  }, [])

  // Optional stock source; a failure just leaves the default (Main).
  useEffect(() => {
    let active = true
    Promise.resolve()
      .then(() => fetchWarehouses({ is_active: 'true' }))
      .then((list) => { if (active) setWarehouses(Array.isArray(list) ? list : []) })
      .catch(() => { if (active) setWarehouses([]) })
    return () => { active = false }
  }, [])

  // Each line's product: load its per-warehouse balances once, so the
  // "available" hint can show the chosen source warehouse's stock. Until they
  // arrive (or if the call fails) the hint falls back to current_stock.
  useEffect(() => {
    lines.forEach((line) => {
      const productId = line.product
      if (productId == null || requestedBalancesRef.current.has(productId)) return
      requestedBalancesRef.current.add(productId)
      Promise.resolve()
        .then(() => fetchProductInventory(productId))
        .then((list) => {
          if (!Array.isArray(list)) return
          setBalancesByProduct((current) => ({ ...current, [productId]: list }))
        })
        .catch(() => { requestedBalancesRef.current.delete(productId) })
    })
  }, [lines])

  // Load initial customer list
  useEffect(() => {
    api.get('/customers/', { params: { is_active: 'true', page: 1 } })
      .then((customerResponse) => { setCustomers(rows(customerResponse.data)) })
      .catch((err) => setError(apiErrorMessage(err)))
      .finally(() => { if (!isEditMode && !isAmendMode) setLoading(false) })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Preload draft (edit mode) or original invoice (amend mode)
  useEffect(() => {
    const sourceId = editDraftId || amendId
    if (!sourceId) { setLoading(false); return }

    fetchInvoice(sourceId)
      .then(async (inv) => {
        if (isEditMode && inv.state !== 'DRAFT') {
          setError(`Only draft invoices can be edited. This invoice is ${inv.state.toLowerCase()}.`)
          setLoading(false)
          return
        }

        if (isAmendMode) setOriginalInvoice(inv)
        if (inv.customer) {
          try {
            const { data: cust } = await api.get(`/customers/${inv.customer}/`)
            setCustomer(cust)
            setPlaceOfSupply(cust.state_code || inv.place_of_supply || '')
          } catch {
            setCustomer({
              id: inv.customer,
              name: inv.customer_name_snapshot || inv.customer_name || `Customer #${inv.customer}`,
              state_code: inv.customer_state_code_snapshot || inv.place_of_supply || '',
              gstin: inv.customer_gstin_snapshot || '',
            })
            setPlaceOfSupply(inv.customer_state_code_snapshot || inv.place_of_supply || '')
          }
        } else {
          setCustomer(WALK_IN)
        }
        setPaymentType(inv.payment_type || 'cash')
        setTaxMode(inv.tax_mode || 'exclusive')
        setPlaceOfSupply((prev) => prev || inv.place_of_supply || '')
        setNotes(inv.notes || '')
        const loadedSource = inv.source_warehouse ? String(inv.source_warehouse) : ''
        setSourceWarehouse(loadedSource)
        setInitialSourceWarehouse(loadedSource)
        setLoadedSourceName(inv.source_warehouse_name || '')

        const lineDetails = await Promise.all(
          (inv.line_items || []).map(async (line) => {
            try {
              const { data: product } = await api.get(`/products/${line.product}/`)
              return {
                key: line.id || `${line.product}-${Math.random()}`,
                product: line.product,
                productData: product,
                quantity: Number(line.quantity),
                salesUnit: line.sales_unit_name || 'piece',
                conversionFactor: Number(line.conversion_factor || 1),
                rate_charged: Number(line.rate_charged),
                hasCustomerPrice: false,
                isManualRate: true,
                discount_amount: Number(line.discount_amount || 0),
                tax_rate: Number(line.tax_rate ?? product.tax_rate ?? 0),
              }
            } catch {
              return {
                key: line.id || `${line.product}-${Math.random()}`,
                product: line.product,
                productData: {
                  id: line.product,
                  name: line.product_name_snapshot || line.product_name || `Product #${line.product}`,
                  sku: line.sku_snapshot || '',
                  mrp: line.mrp_snapshot ?? null,
                  tax_rate: Number(line.tax_rate || 0),
                },
                quantity: Number(line.quantity),
                salesUnit: line.sales_unit_name || 'piece',
                conversionFactor: Number(line.conversion_factor || 1),
                rate_charged: Number(line.rate_charged),
                hasCustomerPrice: false,
                isManualRate: true,
                discount_amount: Number(line.discount_amount || 0),
                tax_rate: Number(line.tax_rate || 0),
              }
            }
          })
        )
        const loadedLines = lineDetails.filter(Boolean)
        setLines(loadedLines)
        setInitialSnapshot(makeInvoiceSnapshot({
          customer: inv.customer ? { id: inv.customer } : WALK_IN,
          paymentType: inv.payment_type || 'cash',
          taxMode: inv.tax_mode || 'exclusive',
          placeOfSupply: inv.customer_state_code_snapshot || inv.place_of_supply || '',
          notes: inv.notes || '',
          lines: loadedLines,
          amendReason: '',
          sourceWarehouse: loadedSource,
        }))
      })
      .catch((err) => setError(apiErrorMessage(err)))
      .finally(() => setLoading(false))
  }, [editDraftId, amendId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const query = customerSearch.trim()
    if (!query) return undefined
    let cancelled = false
    const timer = setTimeout(() => {
      api.get('/customers/', { params: { search: query, is_active: 'true', page: 1 } })
        .then(({ data }) => { if (!cancelled) setCustomers(rows(data).slice(0, 8)) })
        .catch(() => { if (!cancelled) setCustomers([]) })
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [customerSearch])

  useEffect(() => {
    const query = productSearch.trim()
    if (!query) {
      setProductResults([])
      setProductBusy(false)
      setActiveSuggestionIndex(0)
      return undefined
    }
    let cancelled = false
    setProductBusy(true)
    const timer = setTimeout(() => {
      api.get('/products/', { params: { search: query, is_active: 'true', page: 1 } })
        .then(({ data }) => {
          if (!cancelled) {
            const sorted = sortProductsByMrpForSameName(rows(data))
            setProductResults(sorted.slice(0, 8))
            setActiveSuggestionIndex(0)
          }
        })
        .catch(() => { if (!cancelled) setProductResults([]) })
        .finally(() => { if (!cancelled) setProductBusy(false) })
    }, 300)
    return () => { cancelled = true; clearTimeout(timer); setProductBusy(false) }
  }, [productSearch])

  useEffect(() => {
    if (pendingFocusRef.current) {
      const { key, field } = pendingFocusRef.current
      const tryFocus = () => {
        const el = rowRefs.current[key]?.[field]
        if (el) {
          pendingFocusRef.current = null
          el.focus()
          if (typeof el.select === 'function') {
            el.select()
          }
          el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
          return true
        }
        return false
      }
      if (!tryFocus()) {
        const frame = requestAnimationFrame(() => {
          tryFocus()
        })
        return () => cancelAnimationFrame(frame)
      }
    }
  }, [lines])

  useEffect(() => {
    if (!customer.id) {
      setBalance(null)
      setCustomerPricingMap({})
      setPaymentType('cash')
      if (!isEditMode && !isAmendMode) setPlaceOfSupply('')
      return
    }
    if (!isEditMode && !isAmendMode) setPlaceOfSupply(customer.state_code || '')
    api.get(`/customers/${customer.id}/report/`)
      .then(({ data }) => setBalance(data.outstanding_balance))
      .catch((err) => setError(apiErrorMessage(err)))

    fetchCustomerMRPPricing(customer.id)
      .then((data) => {
        const map = pricingMapFrom(data)
        setCustomerPricingMap(map)
        // Refresh rates for lines that haven't been manually overridden
        setLines((currentLines) => applyCustomerRates(currentLines, map))
      })
      .catch(() => setCustomerPricingMap({}))
  }, [customer]) // eslint-disable-line react-hooks/exhaustive-deps

  const filteredCustomers = customers.slice(0, 8)

  const totals = useMemo(() => invoiceTotals(lines, taxMode), [lines, taxMode])
  const rounded = roundOffInvoiceTotal(totals.total, roundOffEnabled)
  // Setting off: the estimate is shown exactly as before.
  const grandTotal = roundOffEnabled ? rounded.total : totals.total

  function chooseCustomer(value) {
    setCustomer(value)
    setCustomerSearch('')
    if (value.id) setPlaceOfSupply(value.state_code || '')
  }

  function handleNumericFocus(e) {
    e.target.select?.()
  }

  function handleSearchKeyDown(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (productResults.length > 0) {
        setActiveSuggestionIndex((prev) => (prev + 1) % productResults.length)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (productResults.length > 0) {
        setActiveSuggestionIndex((prev) => (prev - 1 + productResults.length) % productResults.length)
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (productResults.length > 0 && productResults[activeSuggestionIndex]) {
        addProduct(productResults[activeSuggestionIndex])
      }
    } else if (e.key === 'Escape') {
      setProductSearch('')
      setProductResults([])
      setActiveSuggestionIndex(0)
    }
  }

  function addProduct(product) {
    const existing = lines.find((line) => line.product === product.id)
    let targetKey
    if (existing) {
      targetKey = existing.key
      updateLine(existing.key, 'quantity', Number(existing.quantity || 0) + 1)
    } else {
      targetKey = product.id
      const customerRate = customer?.id ? customerRateFor(product, customerPricingMap) : null
      setLines([...lines, newInvoiceLine(product, customerRate)])
    }
    pendingFocusRef.current = { key: targetKey, field: 'unit' }
    setProductSearch('')
    setProductResults([])
    setActiveSuggestionIndex(0)
  }

  function updateLine(key, field, value) {
    const errorField = { quantity: 'qty', rate_charged: 'rate', discount_amount: 'disc' }[field]
    if (errorField) setLineError(key, errorField, '')
    setLines(
      lines.map((line) => {
        if (line.key !== key) return line
        const next = { ...line, [field]: value }
        if (field === 'rate_charged') {
          next.isManualRate = true
        }
        if (field === 'salesUnit') {
          const box = masterBoxSize(line.productData)
          if (value === 'master box' && box) {
            next.conversionFactor = box
            next.quantity = 1
          } else {
            next.conversionFactor = 1
          }
        }
        return next
      })
    )
  }

  function removeLine(key) {
    delete rowRefs.current[key]
    setLines(lines.filter((line) => line.key !== key))
  }

  const isDirty = useMemo(() => {
    if (isSubmitted) return false
    if (isEditMode || isAmendMode) {
      if (!initialSnapshot) return false
      const currentSnapshot = makeInvoiceSnapshot({
        customer,
        paymentType,
        taxMode,
        placeOfSupply,
        notes,
        lines,
        amendReason,
        sourceWarehouse,
      })
      return currentSnapshot !== initialSnapshot
    }
    const hasCustomer = customer?.id !== null
    const hasCustomerSearch = customerSearch.trim() !== ''
    const hasLines = lines.length > 0
    const hasNotes = notes.trim() !== ''
    const hasNonDefaultPayment = paymentType !== 'cash'
    const hasNonDefaultTax = taxMode !== 'exclusive'
    const hasPlaceOfSupply = placeOfSupply.trim() !== ''
    const hasSourceWarehouse = sourceWarehouse !== ''
    return Boolean(
      hasSourceWarehouse ||
      hasCustomer ||
      hasCustomerSearch ||
      hasLines ||
      hasNotes ||
      hasNonDefaultPayment ||
      hasNonDefaultTax ||
      hasPlaceOfSupply
    )
  }, [
    isSubmitted,
    isEditMode,
    isAmendMode,
    initialSnapshot,
    customer,
    customerSearch,
    lines,
    notes,
    paymentType,
    taxMode,
    placeOfSupply,
    amendReason,
    sourceWarehouse,
  ])

  // Sent only when it differs from the default, so an ordinary counter sale
  // posts exactly the payload it always did. An edited draft that had a
  // warehouse sends null to move back to Main.
  function sourceWarehousePayload() {
    if (sourceWarehouse) return { source_warehouse: Number(sourceWarehouse) }
    if (isEditMode && initialSourceWarehouse) return { source_warehouse: null }
    return {}
  }

  async function saveDraftInternal() {
    if (!lines.length) {
      throw new Error('Add at least one product before saving as draft.')
    }
    if (isAmendMode && !amendReason.trim()) {
      throw new Error('A correction reason is required before submitting.')
    }

    const lineItems = lineItemsPayload(lines)

    try {
      if (isEditMode) {
        const payload = {
          customer: customer.id,
          payment_type: customer.id ? paymentType : 'cash',
          tax_mode: taxMode,
          place_of_supply: placeOfSupply,
          notes,
          line_items: lineItems,
          ...sourceWarehousePayload(),
        }
        await updateDraftInvoice(editDraftId, payload)
        isSubmittedRef.current = true
        setIsSubmitted(true)
        return true
      }

      if (isAmendMode) {
        const payload = {
          reason: amendReason.trim(),
          customer: customer.id,
          payment_type: customer.id ? paymentType : 'cash',
          tax_mode: taxMode,
          place_of_supply: placeOfSupply,
          notes,
          line_items: lineItems,
        }
        await amendInvoice(amendId, payload)
        isSubmittedRef.current = true
        setIsSubmitted(true)
        return true
      }

      const payload = {
        customer: customer.id,
        payment_type: customer.id ? paymentType : 'cash',
        tax_mode: taxMode,
        place_of_supply: placeOfSupply,
        notes,
        line_items: lineItems,
        ...sourceWarehousePayload(),
      }
      const idempotencyKey = `invoice-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      await api.post('/invoices/drafts/', payload, {
        headers: { 'Idempotency-Key': idempotencyKey },
      })
      isSubmittedRef.current = true
      setIsSubmitted(true)
      return true
    } catch (err) {
      throw new Error(apiErrorMessage(err, { action: 'saving draft' }))
    }
  }

  function placeOfSupplyError(value) {
    return stateCode(value) || ''
  }

  // Non-blocking hint: place of supply can legitimately differ from the
  // customer's registered state, so a GSTIN prefix mismatch only warns.
  const placeWarning = !placeOfSupplyError(placeOfSupply) && customer.id
    ? gstinMatchesState(customer.gstin, placeOfSupply) || ''
    : ''

  function lineFieldError(line, field) {
    if (field === 'qty') {
      if (line.quantity === '' || line.quantity == null) return 'Enter a quantity'
      return positiveNumber(line.quantity) || ''
    }
    if (field === 'rate') {
      // A blank rate has always been billed as 0 (see "No MRP rate configured"), so only a bad value is rejected.
      return nonNegativeNumber(line.rate_charged) || ''
    }
    const discount = line.discount_amount
    const base = nonNegativeNumber(discount)
    if (base) return base
    const gross = Number(line.quantity || 0) * Number(line.conversionFactor || 1) * Number(line.rate_charged || 0)
    return Number(discount || 0) > gross ? 'Discount cannot exceed the line amount' : ''
  }

  function setLineError(key, field, message) {
    setLineErrors((current) => {
      const id = `${key}:${field}`
      if ((current[id] || '') === message) return current
      const next = { ...current }
      if (message) next[id] = message
      else delete next[id]
      return next
    })
  }

  function focusLineField(key, field) {
    const el = rowRefs.current[key]?.[field]
    if (el) { el.focus(); el.scrollIntoView?.({ block: 'nearest' }) }
  }

  const unsavedChanges = useUnsavedChanges({
    isDirty,
    isSubmittedRef,
    onSaveDraft: saveDraftInternal,
  })

  async function submit(event, asDraft = false, postDirectly = false) {
    if (event) event.preventDefault()
    if (submitting || posting) return
    setError('')
    if (!lines.length) {
      showError('Add at least one product before creating the invoice.')
      return
    }
    if (isAmendMode && !amendReason.trim()) {
      setAmendError('A correction reason is required before submitting.')
      showError('A correction reason is required before submitting.')
      document.getElementById('amend-reason')?.focus()
      return
    }
    const placeMessage = placeOfSupplyError(placeOfSupply)
    if (placeMessage) {
      setPlaceError(placeMessage)
      showError(placeMessage)
      document.getElementById('place-of-supply')?.focus()
      return
    }
    const nextLineErrors = {}
    let firstInvalid = null
    lines.forEach((line) => {
      ;[['qty', 'qty'], ['rate', 'rate'], ['disc', 'disc']].forEach(([field, ref]) => {
        const message = lineFieldError(line, field)
        if (message) {
          nextLineErrors[`${line.key}:${field}`] = message
          if (!firstInvalid) firstInvalid = { key: line.key, ref, message, name: line.productData.name }
        }
      })
    })
    setLineErrors(nextLineErrors)
    if (firstInvalid) {
      showError(`${firstInvalid.name}: ${firstInvalid.message}.`)
      focusLineField(firstInvalid.key, firstInvalid.ref)
      return
    }
    if (postDirectly) {
      setPosting(true)
    } else {
      setSubmitting(true)
    }

    const lineItems = lineItemsPayload(lines)

    try {
      if (isEditMode) {
        const payload = {
          customer: customer.id,
          payment_type: customer.id ? paymentType : 'cash',
          tax_mode: taxMode,
          place_of_supply: placeOfSupply,
          notes,
          line_items: lineItems,
          ...sourceWarehousePayload(),
        }
        const data = await updateDraftInvoice(editDraftId, payload)
        if (postDirectly) {
          const posted = await postInvoice(editDraftId)
          isSubmittedRef.current = true
          setIsSubmitted(true)
          toast.success('Invoice posted.')
          navigate(`/invoices/${posted.id || editDraftId}`)
          return
        }
        isSubmittedRef.current = true
        setIsSubmitted(true)
        toast.success('Draft changes saved.')
        navigate(`/invoices/${data.id}`)
        return
      }

      if (isAmendMode) {
        const payload = {
          reason: amendReason.trim(),
          customer: customer.id,
          payment_type: customer.id ? paymentType : 'cash',
          tax_mode: taxMode,
          place_of_supply: placeOfSupply,
          notes,
          line_items: lineItems,
        }
        const result = await amendInvoice(amendId, payload)
        isSubmittedRef.current = true
        setIsSubmitted(true)
        toast.success('Correction created. The original invoice was cancelled.')
        navigate(`/invoices/${result.replacement.id}`)
        return
      }

      // Normal creation (draft or posted)
      const payload = {
        customer: customer.id,
        payment_type: customer.id ? paymentType : 'cash',
        tax_mode: taxMode,
        place_of_supply: placeOfSupply,
        notes,
        line_items: lineItems,
        ...sourceWarehousePayload(),
      }
      const idempotencyKey = `invoice-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const url = asDraft ? '/invoices/drafts/' : '/invoices/'
      const { data } = await api.post(url, payload, {
        headers: { 'Idempotency-Key': idempotencyKey },
      })
      isSubmittedRef.current = true
      setIsSubmitted(true)
      toast.success(asDraft ? 'Draft saved.' : 'Invoice created.')
      navigate(`/invoices/${data.id}`)
    } catch (err) {
      showError(
        apiErrorMessage(err, {
          action: isEditMode
            ? postDirectly
              ? 'posting invoice'
              : 'saving draft'
            : isAmendMode
              ? 'correcting invoice'
              : asDraft
                ? 'saving draft'
                : 'creating invoice',
        })
      )
    } finally {
      setSubmitting(false)
      setPosting(false)
    }
  }

  if (loading) return <section className="page-section"><div className="empty-state"><Spinner label="Loading invoice workspace..." /></div></section>

  if (isEditMode && error && !lines.length) {
    return (
      <section className="page-section invoice-page">
        <PageHeader
          eyebrow="Billing / edit draft"
          title="Edit draft invoice"
          actions={<Link className="btn btn-ghost" to="/invoices"><Icon name="arrow-left" /> Back to invoices</Link>}
        />
        <StatusMessage>{error}</StatusMessage>
      </section>
    )
  }

  const sourceOptions = saleSourceOptions(warehouses)
  const mainWarehouse = warehouses.find(isMainWarehouse)
  const sourceAvailability = {
    warehouseId: sourceWarehouse || mainWarehouse?.id || null,
    isMain: !sourceWarehouse || String(sourceWarehouse) === String(mainWarehouse?.id),
  }
  const sourceLabel = sourceOptions.find((w) => String(w.id) === sourceWarehouse)?.name || loadedSourceName || 'the chosen warehouse'
  const pageTitle    = isEditMode ? 'Edit draft invoice' : isAmendMode ? 'Correct invoice' : 'New invoice'
  const pageEyebrow  = isEditMode ? 'Billing / edit draft' : isAmendMode ? `Billing / correct ${originalInvoice?.invoice_number || ''}` : 'Billing / new transaction'
  const submitLabel  = isEditMode ? 'Save changes' : isAmendMode ? 'Create correction' : 'Create invoice'
  const submitNote   = isEditMode
    ? 'Changes are saved to draft. Stock is not affected until posted.'
    : isAmendMode
      ? 'Original cancelled + replacement created atomically.'
      : 'Server evaluates taxes with determinism upon submission. Deducts stock immediately.'

  return (
    <section className="page-section invoice-page">
      <PageHeader
        eyebrow={pageEyebrow}
        title={pageTitle}
        subtitle={<>
          {isEditMode && `Editing draft invoice #${editDraftId}. Changes are saved to draft. Stock is not affected until posted.`}
          {isAmendMode && 'The original invoice will be cancelled and replaced atomically. Rate is always per piece/base unit.'}
          {!isEditMode && !isAmendMode && 'Exact GST splits are computed deterministically when saved.'}
        </>}
        actions={<>
          {isAmendMode && <Link className="btn btn-ghost" to={`/invoices/${amendId}`}><Icon name="arrow-left" /> Back to original</Link>}
          {isEditMode && <Link className="btn btn-ghost" to={`/invoices/${editDraftId}`}><Icon name="arrow-left" /> Back to draft</Link>}
          {!isEditMode && !isAmendMode && <Link className="btn btn-ghost" to="/invoices"><Icon name="arrow-left" /> Back to invoices</Link>}
        </>}
      />
      <StatusMessage>{error}</StatusMessage>

      {isAmendMode && (
        <div className="record-form">
          <div className="form-heading"><div><p className="eyebrow">Amendment</p><h2>Correction reason (required)</h2></div></div>
          <Field label="Reason" required error={amendError}>
            <textarea
              id="amend-reason"
              rows={2}
              value={amendReason}
              onChange={(e) => { setAmendReason(e.target.value); if (amendError) setAmendError('') }}
              onBlur={() => setAmendError(amendReason.trim() ? '' : 'A correction reason is required before submitting.')}
              placeholder="Why is this invoice being corrected? (e.g. wrong quantity, wrong rate)"
              aria-label="Correction reason"
            />
          </Field>
          {originalInvoice && (
            <p className="field-help mt-3">
              Original invoice <strong>{originalInvoice.invoice_number}</strong> will be cancelled and a new replacement will be created. Payments against the original must be re-recorded against the replacement.
            </p>
          )}
        </div>
      )}

      <form onSubmit={submit} className="invoice-layout">
        <div className="invoice-workspace">
          <section className="invoice-card customer-card">
            <div className="section-kicker">01 / Customer</div>
            <label className="ui-field-label" htmlFor="customer-search">Customer <span className="field-hint-inline">(leave empty for a walk-in sale)</span></label>
            <div className="customer-picker">
              <input
                id="customer-search"
                value={customer.id ? customer.name : customerSearch}
                onChange={(event) => { setCustomerSearch(event.target.value); if (customer.id) setCustomer(WALK_IN) }}
                placeholder="Search customer by name..."
                aria-label="Search customer"
              />
              {customerSearch && (
                <div className="suggestion-list">
                  {filteredCustomers.map((item) => (
                    <button type="button" key={item.id} onClick={() => chooseCustomer(item)}>
                      <strong>{item.name}</strong>
                      <span>{[item.customer_type, item.contact_info, item.gstin].filter(Boolean).join(' · ')}</span>
                    </button>
                  ))}
                  {!filteredCustomers.length && <div className="suggestion-empty">No matching customer</div>}
                </div>
              )}
            </div>
            <button
              type="button"
              className={customer.id ? 'walk-in-option' : 'walk-in-option selected'}
              onClick={() => chooseCustomer(WALK_IN)}
            >
              Walk-in (no account)<span>{customer.id ? 'Switch' : 'Selected'}</span>
            </button>
            {customer.id && (
              <div className="customer-context">
                <strong>{customer.name}</strong>
                <span>{customer.customer_type} account</span>
                <b>{balance === null ? 'Loading balance...' : `${money(balance)} outstanding`}</b>
              </div>
            )}
            <CreditRiskHint customerId={customer.id} active={Boolean(customer.id) && paymentType === 'credit'} />
          </section>
          <section className="invoice-card">
            <div className="section-heading">
              <div>
                <div className="section-kicker">02 / Configuration</div>
                <h2>Payment & Tax</h2>
              </div>
              <div className="payment-toggle">
                <button type="button" className={paymentType === 'cash' ? 'selected' : ''} onClick={() => setPaymentType('cash')}>Cash</button>
                <button type="button" className={paymentType === 'credit' ? 'selected' : ''} onClick={() => setPaymentType('credit')} disabled={!customer.id}>Credit</button>
              </div>
            </div>
            {!customer.id && <p className="inline-note mb-4">Walk-in sales are cash only.</p>}
            <div className="form-grid form-grid-2">
              <Field label="Place of supply (State Code)" error={placeError} hint={placeWarning || 'Two-digit GST state code, e.g. 27 for Maharashtra'} className={placeWarning ? 'field-warn' : ''}>
                <input
                  id="place-of-supply"
                  value={placeOfSupply}
                  onChange={(e) => { setPlaceOfSupply(e.target.value); if (placeError) setPlaceError('') }}
                  onBlur={() => setPlaceError(placeOfSupplyError(placeOfSupply))}
                  maxLength="2"
                  inputMode="numeric"
                  placeholder="e.g. 27"
                />
              </Field>
              <Field label="Tax Mode">
                <select value={taxMode} onChange={e => setTaxMode(e.target.value)}>
                  <option value="exclusive">Exclusive</option>
                  <option value="inclusive">Inclusive</option>
                </select>
              </Field>
              {(sourceOptions.length > 0 || sourceWarehouse) && (
                <Field label="Source warehouse">
                  <select
                    value={sourceWarehouse}
                    onChange={(e) => setSourceWarehouse(e.target.value)}
                    disabled={isAmendMode}
                    aria-label="Source warehouse"
                  >
                    <option value="">Main (default)</option>
                    {sourceOptions.map((w) => (
                      <option key={w.id} value={String(w.id)}>{w.name} ({w.code})</option>
                    ))}
                    {sourceWarehouse && !sourceOptions.some((w) => String(w.id) === sourceWarehouse) && (
                      <option value={sourceWarehouse}>{loadedSourceName || `Warehouse #${sourceWarehouse}`}</option>
                    )}
                  </select>
                </Field>
              )}
              <Field label="Notes">
                <input
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="Optional notes on invoice"
                />
              </Field>
            </div>
            {isAmendMode && sourceWarehouse && (
              <p className="inline-note mt-3">The correction draws stock from the original invoice&apos;s warehouse.</p>
            )}
          </section>

          <section className="invoice-card lines-card">
            <div className="section-heading">
              <div>
                <div className="section-kicker">03 / Items</div>
                <h2>What is going out?</h2>
              </div>
              <span className="line-count">{lines.length} line{lines.length === 1 ? '' : 's'}</span>
            </div>

            {lines.length > 0 && (
              <div className="invoice-lines">
                {lines.map((line, index) => {
                  const calculated = calculateLine(line, taxMode)
                  const box = masterBoxSize(line.productData)
                  const baseQty = Number(line.quantity || 0) * Number(line.conversionFactor || 1)
                  const available = availableInWarehouse(line.productData, balancesByProduct[line.product], sourceAvailability)
                  const overStock = baseQty > Number(available)
                  const fixedUnit = Number(line.productData.unit_conversion_factor) <= 1
                  return (
                    <div className="invoice-line new-invoice-line" key={line.key}>
                      <div className="line-number">
                        <span className="line-field-title">#</span>
                        <span className="line-number-val">{String(index + 1).padStart(2, '0')}</span>
                      </div>
                      <div className="line-product">
                        <span className="line-field-title">Product</span>
                        <strong className="line-product-name">{line.productData.name}</strong>
                        <span className="line-product-stock">{formatStockWithBoxes(available, line.productData)} available{sourceWarehouse ? ` in ${sourceLabel}` : ''}</span>
                        {line.salesUnit === 'master box' && box ? (
                          <span className="variant-line">
                            {line.quantity || 0} Box × {box} = {formatQuantityWithUnit(baseQty, line.productData.base_unit || 'piece')}
                            {' · '}rate ₹{Number(line.rate_charged || 0).toFixed(2)}/pc
                          </span>
                        ) : (
                          <span className="variant-line">
                            {baseQty} {line.productData.base_unit || 'pieces'}
                            {' · '}rate ₹{Number(line.rate_charged || 0).toFixed(2)}/pc
                          </span>
                        )}
                      </div>
                      <label className="line-field line-field-unit">
                        <span className="line-field-title">Unit</span>
                        <select
                          ref={(el) => {
                            if (!rowRefs.current[line.key]) rowRefs.current[line.key] = {}
                            rowRefs.current[line.key].unit = el
                          }}
                          value={line.salesUnit}
                          onChange={(event) => updateLine(line.key, 'salesUnit', event.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              const qtyEl = rowRefs.current[line.key]?.qty
                              if (qtyEl) {
                                qtyEl.focus()
                                qtyEl.select?.()
                                qtyEl.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
                              }
                            }
                          }}
                          aria-label={`Sales unit for ${line.productData.name}`}
                        >
                          <option value="piece">{line.productData.base_unit === 'piece' ? 'Piece' : line.productData.base_unit || 'Piece'}</option>
                          {box && <option value="master box">Master Box ({box})</option>}
                        </select>
                      </label>
                      <label className="line-field line-field-qty">
                        <span className="line-field-title">Qty <span className="field-required" aria-hidden="true">*</span></span>
                        <input
                          ref={(el) => {
                            if (!rowRefs.current[line.key]) rowRefs.current[line.key] = {}
                            rowRefs.current[line.key].qty = el
                          }}
                          type="number"
                          min="0.001"
                          step={fixedUnit ? '1' : '0.001'}
                          value={line.quantity}
                          onChange={(event) => updateLine(line.key, 'quantity', event.target.value)}
                          onFocus={handleNumericFocus}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                              e.preventDefault()
                            } else if (e.key === 'Enter') {
                              e.preventDefault()
                              const rateEl = rowRefs.current[line.key]?.rate
                              if (rateEl) {
                                rateEl.focus()
                                rateEl.select?.()
                                rateEl.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
                              }
                            }
                          }}
                          onBlur={() => setLineError(line.key, 'qty', lineFieldError(line, 'qty'))}
                          className={`no-spinner ${overStock ? 'input-warning' : ''}`}
                          aria-label={`Quantity for ${line.productData.name}`}
                          aria-invalid={lineErrors[`${line.key}:qty`] ? 'true' : undefined}
                          placeholder="Qty"
                        />
                      </label>
                      <label className="line-field line-field-mrp">
                        <span className="line-field-title">MRP</span>
                        <input
                          type="text"
                          readOnly
                          tabIndex={-1}
                          value={line.productData?.mrp != null ? `₹${Number(line.productData.mrp).toFixed(2)}` : '—'}
                          className="line-mrp-input"
                          aria-label={`MRP for ${line.productData.name}`}
                        />
                      </label>
                      <label className="line-field line-field-rate">
                        <span className="line-field-title">Rate / Piece <span className="field-required" aria-hidden="true">*</span></span>
                        <input
                          ref={(el) => {
                            if (!rowRefs.current[line.key]) rowRefs.current[line.key] = {}
                            rowRefs.current[line.key].rate = el
                          }}
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.rate_charged}
                          onChange={(event) =>
                            updateLine(line.key, 'rate_charged', event.target.value)
                          }
                          onFocus={handleNumericFocus}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                              e.preventDefault()
                            } else if (e.key === 'Enter') {
                              e.preventDefault()
                              const discEl = rowRefs.current[line.key]?.disc
                              if (discEl) {
                                discEl.focus()
                                discEl.select?.()
                                discEl.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
                              }
                            }
                          }}
                          onBlur={() => setLineError(line.key, 'rate', lineFieldError(line, 'rate'))}
                          placeholder="₹ / pc"
                          className="no-spinner line-rate-input"
                          aria-label={`Selling rate per piece for ${line.productData.name}`}
                          aria-invalid={lineErrors[`${line.key}:rate`] ? 'true' : undefined}
                        />
                        {line.hasCustomerPrice && !line.isManualRate && (
                          <span
                            className="line-rate-hint rate-customer"
                            title={`Customer MRP rate (₹${Number(line.rate_charged).toFixed(2)}/pc)`}
                          >
                            ✓ Customer MRP rate (₹{Number(line.rate_charged).toFixed(2)}/pc)
                          </span>
                        )}
                        {!line.hasCustomerPrice && !line.isManualRate && (
                          <span
                            className="line-rate-hint rate-missing"
                            title={`No MRP ₹${Number(line.productData?.mrp || 0).toFixed(2)} rate configured`}
                          >
                            No MRP rate configured
                          </span>
                        )}
                        {line.isManualRate && (
                          <span className="line-rate-hint rate-manual">
                            (manual override)
                          </span>
                        )}
                      </label>
                      <label className="line-field line-field-disc">
                        <span className="line-field-title">Disc.</span>
                        <div className="disc-input-wrap">
                          <input
                            ref={(el) => {
                              if (!rowRefs.current[line.key]) rowRefs.current[line.key] = {}
                              rowRefs.current[line.key].disc = el
                            }}
                            type="number"
                            min="0"
                            step="0.01"
                            value={line.discount_amount}
                            onChange={(event) => updateLine(line.key, 'discount_amount', event.target.value)}
                            onFocus={handleNumericFocus}
                            onKeyDown={(e) => {
                              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                                e.preventDefault()
                              } else if (e.key === 'Enter') {
                                e.preventDefault()
                                if (productSearchInputRef.current) {
                                  productSearchInputRef.current.focus()
                                  productSearchInputRef.current.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
                                }
                              }
                            }}
                            onBlur={() => setLineError(line.key, 'disc', lineFieldError(line, 'disc'))}
                            className="no-spinner line-disc-input"
                            aria-label={`Discount for ${line.productData.name}`}
                            aria-invalid={lineErrors[`${line.key}:disc`] ? 'true' : undefined}
                            placeholder="0"
                          />
                          <span className="disc-symbol" aria-hidden="true">₹</span>
                        </div>
                      </label>
                      <div className="line-field line-field-tax">
                        <span className="line-field-title">GST</span>
                        <div className="line-val-display">{line.tax_rate}%</div>
                      </div>
                      <div className="line-field line-field-total">
                        <span className="line-field-title">Line Total</span>
                        <div className="line-val-display line-val-total">{money(calculated.total)}</div>
                      </div>
                      <div className="line-field line-field-remove">
                        <span className="line-field-title">&nbsp;</span>
                        <button
                          type="button"
                          className="remove-line"
                          onClick={() => removeLine(line.key)}
                          aria-label="Remove line"
                          title="Remove item"
                        >
                          <Icon name="trash" size={16} />
                        </button>
                      </div>
                      {['qty', 'rate', 'disc'].map((field) => lineErrors[`${line.key}:${field}`] && (
                        <div key={field} className="line-error" role="alert">{lineErrors[`${line.key}:${field}`]}</div>
                      ))}
                    </div>
                  )
                })}
              </div>
            )}

            <label className="ui-field-label product-search-label" htmlFor="product-search-input">Add product</label>
            <div className="product-search">
              <input
                id="product-search-input"
                ref={productSearchInputRef}
                value={productSearch}
                onChange={(event) => setProductSearch(event.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search products by name to add..."
                aria-label="Search products"
              />
              {productSearch && (
                <div className="suggestion-list product-suggestions">
                  {productBusy && !productResults.length && <div className="suggestion-empty">Searching...</div>}
                  {productResults.map((product, idx) => {
                    const summary = variantSummary(product)
                    const stock = formatStockWithBoxes(product.current_stock, product)
                    const isSelected = idx === activeSuggestionIndex
                    return (
                      <button
                        type="button"
                        key={product.id}
                        className={isSelected ? 'active-suggestion' : ''}
                        onClick={() => addProduct(product)}
                        onMouseEnter={() => setActiveSuggestionIndex(idx)}
                      >
                        <strong>{product.name}</strong>
                        {summary && <span className="variant-line">{summary}</span>}
                        <span>{stock} available{product.mrp != null ? ` · MRP ₹${Number(product.mrp).toFixed(2)}` : ''}</span>
                      </button>
                    )
                  })}
                  {!productBusy && !productResults.length && <div className="suggestion-empty">No matching product</div>}
                </div>
              )}
            </div>
          </section>
        </div>
        <aside className="invoice-summary">
          <div className="summary-label">Preview summary</div>
          <div className="summary-customer">{customer.id ? customer.name : 'Walk-in sale'}<span>{paymentType === 'cash' ? 'Cash sale' : 'Credit sale'}</span></div>
          <div className="summary-rows">
            <div><span>Subtotal</span><strong>{money(totals.subtotal)}</strong></div>
            <div><span>Total Discount</span><strong>{money(totals.discount)}</strong></div>
            <div><span>Taxable</span><strong>{money(totals.taxable)}</strong></div>
            {Object.entries(totals.taxBySlab).sort(([a], [b]) => Number(a) - Number(b)).map(([slab, value]) => (
              <div key={slab}><span>{slab}% GST</span><strong>{money(value)}</strong></div>
            ))}
            <div className="summary-tax"><span>Total tax preview</span><strong>{money(totals.tax)}</strong></div>
            {roundOffEnabled && (
              <div data-testid="round-off-row"><span>Round off</span><strong>{formatRoundOff(rounded.roundOff)}</strong></div>
            )}
          </div>
          <div className="grand-total"><span>Grand total (Est.)</span><strong data-testid="grand-total">{money(grandTotal)}</strong></div>
          {isEditMode ? (
            <>
              <button
                type="button"
                id="submit-invoice-btn"
                className="btn btn-secondary submit-invoice"
                onClick={(e) => submit(e, false, false)}
                disabled={submitting || posting || !lines.length}
                aria-busy={(submitting && !posting) || undefined}
              >
                <Icon name="save" /> {submitting && !posting ? 'Saving changes...' : 'Save changes'}
              </button>
              <button
                type="button"
                id="post-invoice-btn"
                className="btn btn-primary submit-invoice"
                onClick={(e) => submit(e, false, true)}
                disabled={submitting || posting || !lines.length}
                aria-busy={posting || undefined}
              >
                <Icon name="check" /> {posting ? 'Posting invoice...' : 'Post invoice'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                id="submit-invoice-btn"
                className="btn btn-primary submit-invoice"
                onClick={(e) => submit(e, false)}
                disabled={submitting || !lines.length}
                aria-busy={submitting || undefined}
              >
                <Icon name="check" /> {submitting ? 'Saving...' : submitLabel}
              </button>
              {!isAmendMode && (
                <button
                  type="button"
                  id="save-draft-btn"
                  className="btn btn-secondary submit-invoice"
                  onClick={(e) => submit(e, true)}
                  disabled={submitting || !lines.length}
                >
                  <Icon name="save" /> Save as draft
                </button>
              )}
            </>
          )}
          <p className="summary-note">{submitNote}</p>
        </aside>
      </form>

      <UnsavedChangesDialog
        isOpen={unsavedChanges.isOpen}
        title="Unsaved Invoice"
        message="You have unsaved changes on this invoice. What would you like to do before leaving?"
        isSaving={unsavedChanges.isSaving}
        error={unsavedChanges.saveError}
        onSaveDraft={unsavedChanges.handleSaveDraft}
        onLeaveWithoutSaving={unsavedChanges.handleLeaveWithoutSaving}
        onCancel={unsavedChanges.handleCancel}
      />
    </section>
  )
}