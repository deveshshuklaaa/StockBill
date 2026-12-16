import { apiErrorMessage } from '../api/client'

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function firstMessage(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      const m = firstMessage(item)
      if (m) return m
    }
  }
  return ''
}

function walk(value, path, fieldErrors, nonField) {
  if (value == null || value === '') return
  if (typeof value === 'string' || typeof value === 'number') {
    if (path) fieldErrors[path] ??= String(value)
    else nonField.push(String(value))
    return
  }
  if (Array.isArray(value)) {
    const hasNested = value.some((item) => isPlainObject(item) || Array.isArray(item))
    if (!hasNested) {
      const m = firstMessage(value)
      if (m) {
        if (path) fieldErrors[path] ??= m
        else nonField.push(m)
      }
      return
    }
    value.forEach((item, i) => walk(item, path ? `${path}.${i}` : String(i), fieldErrors, nonField))
    return
  }
  if (isPlainObject(value)) {
    Object.entries(value).forEach(([k, v]) => {
      walk(v, path ? `${path}.${k}` : k, fieldErrors, nonField)
    })
  }
}

/**
 * Map a Django REST Framework error onto form fields.
 * Accepts an axios error or a bare response body.
 * Nested errors use dotted keys: {lines: [{qty: ['x']}]} -> 'lines.0.qty'.
 * Non-400 errors (and non-object bodies) produce only a nonFieldError.
 *
 * @param {*} error
 * @returns {{fieldErrors: Object<string, string>, nonFieldError: string}}
 */
export function mapFieldErrors(error) {
  const fieldErrors = {}
  const isAxios = isPlainObject(error) && ('response' in error || error.isAxiosError || 'request' in error)
  const status = isAxios ? error.response?.status : 400
  const data = isAxios ? error.response?.data : error

  if (isAxios && status !== 400) {
    return { fieldErrors, nonFieldError: apiErrorMessage(error) }
  }
  if (!isPlainObject(data)) {
    const text = firstMessage(data)
    return {
      fieldErrors,
      nonFieldError: text || (isAxios ? apiErrorMessage(error) : ''),
    }
  }

  const nonField = []
  Object.entries(data).forEach(([key, value]) => {
    if (key === 'non_field_errors' || key === 'detail') {
      const m = firstMessage(value)
      if (m) nonField.push(m)
    } else {
      walk(value, key, fieldErrors, nonField)
    }
  })
  return { fieldErrors, nonFieldError: nonField.join(' ') }
}

/**
 * Move keyboard focus to the first field marked aria-invalid inside `root`
 * (falls back to the first invalid field in any form). Runs after the
 * current render so freshly set errors are in the DOM.
 * @param {Element|null|undefined} root
 */
export function focusFirstInvalid(root) {
  setTimeout(() => {
    const el = root?.querySelector?.('[aria-invalid="true"]') || document.querySelector('form [aria-invalid="true"]')
    el?.focus()
  }, 0)
}
