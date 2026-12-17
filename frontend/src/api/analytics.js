import api from './client'

// Read-only Insights endpoints (admin only). Empty params are not sent, so
// "Auto" granularity and "All warehouses" fall back to the server defaults.
// Contract: divya_enterprises/analytics/API.md

function compact(values) {
  const params = {}
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') params[key] = value
  })
  return params
}

export async function fetchSalesTrend({ from, to, granularity = '', warehouse = '' } = {}) {
  const { data } = await api.get('/analytics/sales-trend/', { params: compact({ from, to, granularity, warehouse }) })
  return data
}

export async function fetchMargins({ from, to, warehouse = '', by = 'product', sort = 'margin' } = {}) {
  const { data } = await api.get('/analytics/margins/', { params: compact({ from, to, warehouse, by, sort }) })
  return data
}

export async function fetchTopMovers({ from, to, warehouse = '', metric = 'revenue', limit = 20 } = {}) {
  const { data } = await api.get('/analytics/top-movers/', { params: compact({ from, to, warehouse, metric, limit }) })
  return data
}

export async function fetchReceivablesAging({ dsoDays = '' } = {}) {
  const { data } = await api.get('/analytics/receivables-aging/', { params: compact({ dso_days: dsoDays }) })
  return data
}

export async function fetchDeadStock({ days = 90, warehouse = '' } = {}) {
  const { data } = await api.get('/analytics/dead-stock/', { params: compact({ days, warehouse }) })
  return data
}

export async function fetchCustomerRfm({ days = 365 } = {}) {
  const { data } = await api.get('/analytics/customers/rfm/', { params: compact({ days }) })
  return data
}

export async function fetchCustomersAtRisk({ recentWeeks = 8, dropPct = 50 } = {}) {
  const { data } = await api.get('/analytics/customers/at-risk/', {
    params: compact({ recent_weeks: recentWeeks, drop_pct: dropPct }),
  })
  return data
}

export async function fetchCustomerInsights(customerId) {
  const { data } = await api.get(`/analytics/customers/${customerId}/insights/`)
  return data
}
