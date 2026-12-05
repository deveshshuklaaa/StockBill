// Invoice line arithmetic and payload shape, shared by the desktop New
// Invoice page and the mobile New order screen so both bill identically.
// These figures are a preview: the server computes the authoritative GST
// split and totals when the invoice is saved or posted.

export function calculateLine(line, taxMode) {
  const quantity = Number(line.quantity) || 0
  const factor = Number(line.conversionFactor) || 1
  const baseQty = quantity * factor
  const rate = Number(line.rate_charged) || 0
  const discount = Number(line.discount_amount) || 0
  const taxRate = Number(line.tax_rate) || 0

  const gross = baseQty * rate
  const net = gross - discount
  let taxable = net
  let tax = net * taxRate / 100
  if (taxMode === 'inclusive') {
    taxable = net / (1 + taxRate / 100)
    tax = net - taxable
  }
  return { subtotal: gross, discount, taxable, tax, total: taxable + tax, baseQty }
}

export function invoiceTotals(lines, taxMode) {
  return lines.reduce((result, line) => {
    const calculated = calculateLine(line, taxMode)
    result.subtotal += calculated.subtotal
    result.discount += calculated.discount
    result.taxable += calculated.taxable
    result.tax += calculated.tax
    result.total += calculated.total
    result.taxBySlab[line.tax_rate] = (result.taxBySlab[line.tax_rate] || 0) + calculated.tax
    return result
  }, { subtotal: 0, discount: 0, taxable: 0, tax: 0, total: 0, taxBySlab: {} })
}

// rate_charged is ALWAYS per base unit/piece.
export function lineItemsPayload(lines) {
  return lines.map((line) => ({
    product: line.product,
    quantity: Number(line.quantity),
    sales_unit_name: line.salesUnit,
    conversion_factor: Number(line.conversionFactor),
    rate_charged: Number(line.rate_charged),
    discount_amount: Number(line.discount_amount || 0),
    tax_rate: line.tax_rate,
  }))
}

// Customer MRP pricing response -> { "120.00": ratePerPiece } (active slabs only).
export function pricingMapFrom(data) {
  const map = {}
  ;(data?.pricing || []).forEach((p) => {
    if (p.is_active) {
      map[Number(p.mrp).toFixed(2)] = Number(p.rate_per_piece)
    }
  })
  return map
}

// The customer's agreed per-piece rate for this product's MRP, or null.
export function customerRateFor(product, pricingMap) {
  const mrpKey = product?.mrp != null ? Number(product.mrp).toFixed(2) : null
  if (mrpKey && pricingMap && pricingMap[mrpKey] !== undefined) return pricingMap[mrpKey]
  return null
}

// After the customer changes: lines whose rate was not typed by hand take
// the new customer's MRP rate, or go blank when there is none.
export function applyCustomerRates(lines, pricingMap) {
  return lines.map((line) => {
    if (line.isManualRate) return line
    const rate = customerRateFor(line.productData, pricingMap)
    if (rate !== null) {
      return { ...line, rate_charged: rate, hasCustomerPrice: true }
    }
    return { ...line, rate_charged: '', hasCustomerPrice: false }
  })
}

// A new piece-unit line for a product picked from search.
export function newInvoiceLine(product, rate) {
  const hasCustomerPrice = rate !== null && rate !== undefined
  return {
    key: product.id,
    product: product.id,
    productData: product,
    quantity: 1,
    salesUnit: 'piece',
    conversionFactor: 1,
    rate_charged: hasCustomerPrice ? rate : '',
    hasCustomerPrice,
    isManualRate: false,
    discount_amount: 0,
    tax_rate: Number(product.tax_rate) || 0,
  }
}
