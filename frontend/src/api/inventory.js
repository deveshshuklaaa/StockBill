import api, { fetchAllPages } from './client'
import { XLSX_TYPE, defaultExportName, saveBlobResponse } from './download'

export function rows(data) { return Array.isArray(data) ? data : data?.results || [] }

export async function fetchInventoryBalances({ page = 1, product = '', warehouse = '', search = '' } = {}) {
  const params = { page }
  if (product) params.product = product
  if (warehouse) params.warehouse = warehouse
  if (search) params.search = search
  const { data } = await api.get('/inventory-balances/', { params })
  return data
}

export async function fetchStockLedger({ page = 1, product = '', warehouse = '', movement_type = '', from = '', to = '', reference = '' } = {}) {
  const params = { page }
  if (product) params.product = product
  if (warehouse) params.warehouse = warehouse
  if (movement_type) params.movement_type = movement_type
  if (from) params.from = from
  if (to) params.to = to
  if (reference) params.reference = reference
  const { data } = await api.get('/stock-ledger/', { params })
  return data
}

export async function fetchProductInventory(productId) {
  const { data } = await api.get('/inventory-balances/', { params: { product: productId } })
  return rows(data)
}

// Every product matching the filters (all pages), for dropdowns.
export function fetchAllProducts(params = {}) {
  return fetchAllPages(fetchProducts, params)
}

export async function fetchProducts({ page = 1, page_size, is_active, search } = {}) {
  const params = { page }
  if (page_size) params.page_size = page_size
  if (is_active !== undefined) params.is_active = is_active
  if (search) params.search = search
  const { data } = await api.get('/products/', { params })
  return data
}

// Stock left (quantity > 0) as an Excel file, using the Inventory page's filters.
export async function exportInventoryXlsx({ warehouse = '', search = '' } = {}) {
  const params = {}
  if (warehouse) params.warehouse = warehouse
  if (search) params.search = search
  const response = await api.get('/reports/inventory/export/', { params, responseType: 'blob' })
  return saveBlobResponse(response, defaultExportName('inventory'), XLSX_TYPE)
}
