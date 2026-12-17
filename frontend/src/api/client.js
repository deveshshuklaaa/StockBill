import axios from 'axios'

const api = axios.create({
  baseURL: import.meta.env?.VITE_API_BASE_URL || 'http://localhost:8000/api',
  headers: { 'Content-Type': 'application/json' },
})

api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem('stockbill_token')
  if (token) config.headers.Authorization = `Token ${token}`
  return config
})

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (error.response?.data instanceof Blob) {
      try {
        const text = await error.response.data.text()
        try {
          error.response.data = JSON.parse(text)
        } catch {
          if (text) error.response.data = { detail: text }
        }
      } catch {
        // preserve original blob
      }
    }
    return Promise.reject(error)
  }
)

// A request that never got a response: server down, refused, or blocked by
// the browser (CORS). err.response is undefined in all of these cases.
function isNetworkFailure(error) {
  return !error?.response
}

const GENERIC = 'Something went wrong. Please try again.'

// "line_items" -> "Line items"
function fieldLabel(key) {
  const words = String(key).replace(/_/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : ''
}

// DRF's stock per-field messages ("This field is required.") do not say
// which field they are about. Name the field in a sentence instead of
// showing a raw "field_name:" prefix.
function plainFieldMessage(message, key) {
  const text = String(message).trim()
  if (key && /^This field\b/.test(text) && key !== 'non_field_errors') {
    return text.replace(/^This field/, fieldLabel(key))
  }
  return text
}

// Every message string in a DRF error body, in order, without field names.
function collectMessages(value, key, out) {
  if (value == null || value === '') return out
  if (typeof value === 'string' || typeof value === 'number') {
    out.push(plainFieldMessage(value, key))
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectMessages(item, key, out))
  } else if (typeof value === 'object') {
    Object.entries(value).forEach(([k, v]) => collectMessages(v, /^\d+$/.test(k) ? key : k, out))
  }
  return out
}

function joinMessages(messages) {
  const unique = [...new Set(messages.filter(Boolean))]
  return unique.map((m) => (/[.!?]$/.test(m) ? m : `${m}.`)).join(' ')
}

// A whole HTML page (e.g. Django's debug 404 or a proxy error page) is never a message.
const looksLikeHtml = (text) => /^\s*</.test(text) || /<html[\s>]/i.test(text)

function validationMessage(data) {
  if (typeof data?.detail === 'string') return data.detail
  if (typeof data === 'string') return looksLikeHtml(data) ? '' : data
  if (Array.isArray(data) || (typeof data === 'object' && data !== null)) {
    return joinMessages(collectMessages(data, null, [])) || GENERIC
  }
  return GENERIC
}

export function apiErrorMessage(error) {
  if (isNetworkFailure(error)) {
    return "Couldn't reach the server. Check your connection and try again."
  }
  const status = error.response?.status
  const data = error.response?.data
  if (data instanceof Blob) {
    return GENERIC
  }
  if (status === 503) {
    const message = typeof data?.detail === 'string' ? data.detail : ''
    return message || 'Service is temporarily unavailable.'
  }
  if (status === 400) {
    const message = validationMessage(data)
    return message || 'The submitted values are invalid.'
  }
  if (status === 401) return 'Your session has expired. Please log in again.'
  if (status === 403) return 'You do not have permission to perform this action.'
  if (status === 409) {
    const message = typeof data?.detail === 'string' ? data.detail : ''
    return message || 'This looks like a duplicate submission. Please refresh and try again.'
  }
  if (status >= 500) return 'Something went wrong on our side. Please try again.'
  if (status === 404 && (typeof data !== 'object' || data === null || typeof data.detail !== 'string')) {
    return "The server doesn't have this yet. If the app was just updated, restart the server and try again."
  }
  const message = validationMessage(data)
  return message || GENERIC
}

// 403 message tailored for a specific action, e.g. purchase posting.
export function apiForbiddenMessage(error, forbiddenAction = 'perform this action') {
  if (error?.response?.status === 403) return `You do not have permission to ${forbiddenAction}.`
  return apiErrorMessage(error)
}

// Walk a paginated list endpoint and return every row. For pickers that must
// offer the full list (suppliers, customers, products). The server caps
// page_size at 100; MAX_PAGES guards against a runaway loop.
const MAX_PAGES = 50
export async function fetchAllPages(fetchPage, params = {}) {
  const all = []
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = await fetchPage({ ...params, page, page_size: 100 })
    if (Array.isArray(data)) return data
    all.push(...(data?.results || []))
    if (!data?.next) break
  }
  return all
}

export default api
