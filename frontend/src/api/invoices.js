import api from './client'

export function rows(data) { return Array.isArray(data) ? data : data?.results || [] }

export async function fetchInvoices({ page = 1, search = '', state = '', paymentType = '', from = '', to = '' } = {}) {
  const params = { page }
  if (search) params.search = search
  if (state) params.state = state
  if (paymentType) params.payment_type = paymentType
  if (from) params.from = from
  if (to) params.to = to
  const { data } = await api.get('/invoices/', { params })
  return data
}

export async function fetchInvoice(id) {
  const { data } = await api.get(`/invoices/${id}/`)
  return data
}

export async function cancelInvoice(id, reason) {
  const { data } = await api.post(`/invoices/${id}/cancel/`, { reason })
  return data
}

export async function fetchInvoicePdf(id, { copy = 'original', disposition = 'inline' } = {}) {
  const response = await api.get(`/invoices/${id}/pdf/`, {
    params: { copy, disposition },
    responseType: 'blob',
  })
  return response.data
}

export async function printInvoicePdf(id, { copy = 'original', invoiceNumber = '' } = {}) {
  let win = null
  try {
    win = window.open('', '_blank')
    if (win && win.document) {
      win.document.title = 'Loading invoice...'
    }
  } catch {
    win = null
  }

  try {
    const data = await fetchInvoicePdf(id, { copy, disposition: 'inline' })
    const pdfBlob = data instanceof Blob && data.type === 'application/pdf'
      ? data
      : new Blob([data], { type: 'application/pdf' })
    const blobUrl = URL.createObjectURL(pdfBlob)
    const copyLabel = copy.charAt(0).toUpperCase() + copy.slice(1)
    const title = `Invoice ${invoiceNumber || id} - ${copyLabel}`

    if (win && !win.closed && win.document) {
      win.document.open()
      win.document.write(`<!DOCTYPE html><html><head><title>${title}</title><style>@page{size:A4 portrait;margin:0;}html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#525659;}embed{width:100%;height:100%;border:none;}@media print{body{background:transparent;}embed{width:100%;height:100%;}}</style></head><body><embed src="${blobUrl}" type="application/pdf" width="100%" height="100%" /></body></html>`)
      win.document.close()
    } else {
      const link = document.createElement('a')
      link.href = blobUrl
      link.download = `invoice-${invoiceNumber || id}-${copy}.pdf`
      document.body.appendChild(link)
      link.click()
      link.remove()
    }
    return blobUrl
  } catch (err) {
    if (win && !win.closed) {
      try { win.close() } catch {}
    }
    throw err
  }
}

export async function updateDraftInvoice(id, payload) {
  const { data } = await api.patch(`/invoices/${id}/draft/`, payload)
  return data
}

export async function postInvoice(id) {
  const { data } = await api.post(`/invoices/${id}/post/`)
  return data
}

export async function fetchCorrectionEligibility(id) {
  const { data } = await api.get(`/invoices/${id}/correction-eligibility/`)
  return data // { eligible: bool, reason: string }
}

export async function amendInvoice(id, payload) {
  const { data } = await api.post(`/invoices/${id}/amend/`, payload)
  return data // { original: Invoice, replacement: Invoice }
}

export async function fetchInvoiceItemSummary(invoiceIds) {
  const { data } = await api.post('/invoices/item-summary/', { invoice_ids: invoiceIds })
  return data
}

export async function exportInvoiceItemSummaryXlsx(invoiceIds) {
  const response = await api.post(
    '/invoices/item-summary/export/',
    { invoice_ids: invoiceIds },
    { responseType: 'blob' }
  )
  const blob = new Blob([response.data], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  const today = new Date().toISOString().split('T')[0]
  link.download = `StockBill_Item_Wise_Summary_${today}.xlsx`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
  return blob
}

// Staff-readable billing switches (the business profile itself is admin-only).
export async function fetchBillingSettings() {
  const { data } = await api.get('/billing-settings/')
  return data
}

export async function deleteDraftInvoice(id) {
  const { data } = await api.delete(`/invoices/${id}/draft/`)
  return data
}

// Sales return against a POSTED invoice. destination_warehouse is optional;
// leaving it out returns the goods to Main, as before.
export async function createCreditNote(payload) {
  const { data } = await api.post('/credit-notes/', payload)
  return data
}


// Create an invoice: posted straight away (deducts stock), or as a draft.
// Same endpoints and Idempotency-Key header as the desktop New Invoice page.
export async function createInvoice(payload, { draft = false } = {}) {
  const idempotencyKey = `invoice-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const url = draft ? '/invoices/drafts/' : '/invoices/'
  const { data } = await api.post(url, payload, { headers: { 'Idempotency-Key': idempotencyKey } })
  return data
}
