import api, { fetchAllPages } from './client'
import { XLSX_TYPE, defaultExportName, saveBlobResponse } from './download'

export function rows(data) { return Array.isArray(data) ? data : data?.results || [] }

export async function fetchCustomers({ page = 1, page_size, search = '', isActive = '' } = {}) {
  const params = { page }
  if (page_size) params.page_size = page_size
  if (search) params.search = search
  if (isActive) params.is_active = isActive
  const { data } = await api.get('/customers/', { params })
  return data
}

export async function fetchCustomer(id) {
  const { data } = await api.get(`/customers/${id}/`)
  return data
}

// Optional { from, to } (YYYY-MM-DD) limit the account statement; earlier
// entries come back as a brought-forward opening balance.
export async function fetchCustomerReport(id, { from = '', to = '' } = {}) {
  const params = {}
  if (from) params.from = from
  if (to) params.to = to
  const { data } = await api.get(`/customers/${id}/report/`, { params })
  return data
}

export async function archiveCustomer(id) {
  await api.delete(`/customers/${id}/`)
}

export async function reactivateCustomer(id) {
  const { data } = await api.patch(`/customers/${id}/`, { is_active: true })
  return data
}

export async function fetchPayments({ page = 1, customer = '', paymentMethod = '', from = '', to = '' } = {}) {
  const params = { page }
  if (customer) params.customer = customer
  if (paymentMethod) params.payment_method = paymentMethod
  if (from) params.from = from
  if (to) params.to = to
  const { data } = await api.get('/payments/', { params })
  return data
}

export async function recordPayment({ customer, invoice = null, amount, paymentMethod = 'cash', referenceNumber = '', notes = '' }) {
  const payload = {
    customer,
    amount,
    payment_method: paymentMethod,
  }
  if (invoice) payload.invoice = invoice
  if (referenceNumber) payload.reference_number = referenceNumber
  if (notes) payload.notes = notes
  const { data } = await api.post('/payments/', payload)
  return data
}

export async function reversePayment(id, amount, reason) {
  const { data } = await api.post(`/payments/${id}/reverse/`, { amount, reason })
  return data
}

export async function fetchCustomerMRPPricing(customerId) {
  const { data } = await api.get(`/customers/${customerId}/mrp-pricing/`)
  return data
}

export async function saveCustomerMRPPricing(customerId, pricingData) {
  const { data } = await api.post(`/customers/${customerId}/mrp-pricing/`, pricingData)
  return data
}

export async function updateCustomerMRPPricing(customerId, pricingId, pricingData) {
  const { data } = await api.patch(
    `/customers/${customerId}/mrp-pricing/${pricingId}/`,
    pricingData
  )
  return data
}

export async function deleteCustomerMRPPricing(customerId, pricingId) {
  const { data } = await api.delete(
    `/customers/${customerId}/mrp-pricing/${pricingId}/`
  )
  return data
}

export async function lookupCustomerMRPPricing(customerId, mrp) {
  const { data } = await api.get(`/customers/${customerId}/mrp-pricing/lookup/`, {
    params: { mrp },
  })
  return data
}

function customerExportParams({ search = '', isActive = '' } = {}) {
  const params = {}
  if (search) params.search = search
  if (isActive) params.is_active = isActive
  return params
}

export async function exportCustomersXlsx(filters) {
  const response = await api.get('/customers/export/', { params: customerExportParams(filters), responseType: 'blob' })
  return saveBlobResponse(response, defaultExportName('customers'), XLSX_TYPE)
}

export async function exportCustomerOutstandingXlsx(filters) {
  const response = await api.get('/customers/export/outstanding/', { params: customerExportParams(filters), responseType: 'blob' })
  return saveBlobResponse(response, defaultExportName('customer-outstanding'), XLSX_TYPE)
}

// Every customer (all pages), for dropdowns.
export function fetchAllCustomers(params = {}) {
  return fetchAllPages(fetchCustomers, params)
}

// Printable statement of account (.xlsx), mirroring exportSupplierStatement.
export async function exportCustomerStatement(customerId, { from = '', to = '' } = {}) {
  const params = {}
  if (from) params.from = from
  if (to) params.to = to
  const response = await api.get(`/customers/${customerId}/statement/export/`, { params, responseType: 'blob' })
  return saveBlobResponse(response, defaultExportName('customer-statement'), XLSX_TYPE)
}
