// Pure client-side validators for Indian GST billing forms.
// Every validator takes a value and returns null when valid, or a short
// user-facing message. Empty values are valid (except for `required`), so
// rules compose: [required, gstin].

const isEmpty = (v) => v == null || (typeof v === 'string' && v.trim() === '')
const str = (v) => String(v).trim()

/** @param {*} v @returns {string|null} */
export function required(v) {
  return isEmpty(v) ? 'This field is required' : null
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const GSTIN_PATTERN = /^(0[1-9]|[12]\d|3[0-8])[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/

/**
 * Official GSTIN check character for the first 14 characters.
 * @param {string} first14 uppercase
 * @returns {string}
 */
export function gstinCheckChar(first14) {
  let sum = 0
  for (let i = 0; i < 14; i += 1) {
    const product = GSTIN_CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2)
    sum += Math.floor(product / 36) + (product % 36)
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36]
}

/** @param {*} v @returns {string|null} */
export function gstin(v) {
  if (isEmpty(v)) return null
  const g = str(v).toUpperCase()
  if (g.length !== 15) return 'GSTIN must be 15 characters'
  if (!GSTIN_PATTERN.test(g)) return 'GSTIN format is invalid'
  if (gstinCheckChar(g.slice(0, 14)) !== g[14]) return 'GSTIN check digit is wrong'
  return null
}

/** Indian mobile: optional +91 / 91 / 0 prefix, spaces and hyphens allowed. @param {*} v */
export function phone(v) {
  if (isEmpty(v)) return null
  const s = str(v)
  if (!/^[+\d][\d\s-]*$/.test(s)) return 'Enter a valid 10-digit mobile number'
  let digits = s.replace(/[\s-]/g, '')
  if (digits.startsWith('+91')) digits = digits.slice(3)
  else if (s.startsWith('+')) return 'Enter a valid 10-digit mobile number'
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2)
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  return /^[6-9]\d{9}$/.test(digits) ? null : 'Enter a valid 10-digit mobile number'
}

/** @param {*} v */
export function email(v) {
  if (isEmpty(v)) return null
  return /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(str(v)) ? null : 'Enter a valid email address'
}

/** @param {*} v */
export function pincode(v) {
  if (isEmpty(v)) return null
  return /^[1-9]\d{5}$/.test(str(v)) ? null : 'Pincode must be 6 digits'
}

/** @param {*} v */
export function hsn(v) {
  if (isEmpty(v)) return null
  return /^(\d{4}|\d{6}|\d{8})$/.test(str(v)) ? null : 'HSN must be 4, 6 or 8 digits'
}

/** Two-digit GST state code 01-38, plus 96 (Other Country) and 97 (Other Territory). @param {*} v */
export function stateCode(v) {
  if (isEmpty(v)) return null
  const s = str(v)
  return /^(0[1-9]|[12]\d|3[0-8]|96|97)$/.test(s) ? null : 'Enter a valid 2-digit state code'
}

/**
 * Message when the GSTIN's state prefix differs from the state code.
 * @param {*} gstinValue @param {*} state
 */
export function gstinMatchesState(gstinValue, state) {
  if (isEmpty(gstinValue) || isEmpty(state)) return null
  const prefix = str(gstinValue).slice(0, 2)
  const code = str(state).padStart(2, '0')
  return prefix === code ? null : 'GSTIN state code does not match the selected state'
}

const toNumber = (v) => (typeof v === 'number' ? v : Number(str(v)))

/** @param {*} v */
export function positiveNumber(v) {
  if (isEmpty(v)) return null
  const n = toNumber(v)
  return Number.isFinite(n) && n > 0 ? null : 'Must be greater than 0'
}

/** @param {*} v */
export function nonNegativeNumber(v) {
  if (isEmpty(v)) return null
  const n = toNumber(v)
  return Number.isFinite(n) && n >= 0 ? null : 'Must be 0 or more'
}

/**
 * Factory: at most `n` decimal places.
 * @param {number} n
 * @returns {(v: *) => string|null}
 */
export function maxDecimals(n) {
  return (v) => {
    if (isEmpty(v)) return null
    const s = str(v)
    const match = /^[+-]?\d*\.?(\d*)$/.exec(s)
    if (!match) return null // not a plain decimal; numeric rules report that
    return match[1].length <= n ? null : `Use at most ${n} decimal place${n === 1 ? '' : 's'}`
  }
}

/** YYYY-MM-DD must not be after local today. @param {*} v */
export function dateNotFuture(v) {
  if (isEmpty(v)) return null
  const s = str(v)
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return 'Enter a valid date'
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const parsed = new Date(y, mo - 1, d)
  if (parsed.getFullYear() !== y || parsed.getMonth() !== mo - 1 || parsed.getDate() !== d) {
    return 'Enter a valid date'
  }
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return parsed > today ? 'Date cannot be in the future' : null
}

/**
 * Run rules per field; return only failing fields with their first message.
 * @param {Object} values
 * @param {Object<string, Array<(v: *, values: Object) => string|null>>} rules
 * @returns {Object<string, string>}
 */
export function validateForm(values, rules) {
  const errors = {}
  Object.entries(rules || {}).forEach(([field, fns]) => {
    for (const fn of fns) {
      const message = fn(values?.[field], values)
      if (message) {
        errors[field] = message
        break
      }
    }
  })
  return errors
}

/**
 * Report/statement date range: both required and from <= to. Future end
 * dates are allowed (e.g. a range up to the financial-year end).
 * @returns {{from?: string, to?: string}} messages keyed by the failing end
 */
export function dateRangeErrors(from, to) {
  const errors = {}
  const fromError = required(from)
  const toError = required(to)
  if (fromError) errors.from = fromError
  if (toError) errors.to = toError
  if (!errors.from && !errors.to && from > to) errors.to = 'End date must be on or after the start date'
  return errors
}

/**
 * Wrap a rule so a value already saved on the record passes unchanged.
 * Legacy records that predate a rule stay editable; a new or changed value
 * is checked in full. Comparison ignores case and surrounding spaces.
 * @param {*} saved the value currently stored on the record ('' for new)
 * @param {(v:*, all?:object) => (string|null)} rule
 */
export function keepSaved(saved, rule) {
  const norm = (x) => String(x ?? '').trim().toUpperCase()
  return (v, all) => (norm(saved) !== '' && norm(v) === norm(saved) ? null : rule(v, all))
}

const EMAIL_LIKE = /@/
/**
 * Free-text contact field: one or more numbers separated by "/", "," or ";".
 * Each part may be an Indian mobile (see `phone`), a landline with STD code
 * (10-11 digits starting 0, e.g. 022-23456789) or an email address.
 * @param {*} v @returns {string|null}
 */
export function contactPhone(v) {
  if (isEmpty(v)) return null
  const parts = str(v).split(/[\/,;]/).map((p) => p.trim()).filter(Boolean)
  for (const part of parts) {
    if (EMAIL_LIKE.test(part)) { if (email(part)) return 'Enter a valid phone number or email'; continue }
    if (!phone(part)) continue
    const digits = part.replace(/[\s-]/g, '')
    if (/^0\d{9,10}$/.test(digits)) continue
    return 'Enter a 10-digit mobile or a landline with STD code'
  }
  return null
}
