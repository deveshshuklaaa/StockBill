import { useEffect, useState } from 'react'
import { SearchIcon } from './icons'

export function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function shortDate(value) {
  if (!value) return ''
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

export function ScreenHeader({ eyebrow, title, children }) {
  return <header className="m-screen-head">
    <div>
      {eyebrow && <p className="m-eyebrow">{eyebrow}</p>}
      <h1>{title}</h1>
    </div>
    {children}
  </header>
}

// Search box with a 300 ms debounce, like the desktop list pages.
export function SearchField({ label, placeholder, onSearch, inputRef, autoFocus = false }) {
  const [value, setValue] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => onSearch(value.trim()), 300)
    return () => clearTimeout(timer)
  }, [value]) // eslint-disable-line react-hooks/exhaustive-deps
  return <label className="m-search">
    <SearchIcon />
    <input
      ref={inputRef}
      type="search"
      inputMode="search"
      enterKeyHint="search"
      autoComplete="off"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      placeholder={placeholder}
      aria-label={label}
      autoFocus={autoFocus}
    />
  </label>
}

export function Empty({ children }) {
  return <div className="m-empty">{children}</div>
}

export const PAYMENT_STATUS_LABELS = { paid: 'Paid', credit: 'Unpaid', partially_paid: 'Part paid' }
