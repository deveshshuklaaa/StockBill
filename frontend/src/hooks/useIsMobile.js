import { useSyncExternalStore } from 'react'

// Phones get the mobile shell and screens; everything wider keeps the
// desktop layout exactly as it was.
export const MOBILE_QUERY = '(max-width: 768px)'

function mediaQuery() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  return window.matchMedia(MOBILE_QUERY)
}

function subscribe(onChange) {
  const query = mediaQuery()
  if (!query) return () => {}
  if (query.addEventListener) {
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }
  query.addListener(onChange) // Safari < 14
  return () => query.removeListener(onChange)
}

function snapshot() {
  return Boolean(mediaQuery()?.matches)
}

export function useIsMobile() {
  return useSyncExternalStore(subscribe, snapshot, () => false)
}
