import api from './client'

// Read-only Insights endpoints (admin only). Empty params are not sent, so
// "Auto" granularity and "All warehouses" fall back to the server defaults.
export async function fetchSalesTrend({ from, to, granularity = '', warehouse = '' } = {}) {
  const params = {}
  if (from) params.from = from
  if (to) params.to = to
  if (granularity) params.granularity = granularity
  if (warehouse) params.warehouse = warehouse
  const { data } = await api.get('/analytics/sales-trend/', { params })
  return data
}
