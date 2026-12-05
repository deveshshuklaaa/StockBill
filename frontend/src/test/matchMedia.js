import { act } from '@testing-library/react'

// jsdom has no matchMedia. This stands in for it: every query reports
// `matches`, and setViewportMatches() flips it and fires 'change' like a
// real resize across the breakpoint.
export function installMatchMedia(initialMatches) {
  let matches = initialMatches
  const listeners = new Set()
  const original = window.matchMedia
  window.matchMedia = (query) => ({
    get matches() { return query.includes('display-mode') ? false : matches },
    media: query,
    onchange: null,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener),
    dispatchEvent: () => true,
  })
  return {
    setViewportMatches(next) {
      matches = next
      act(() => { listeners.forEach((listener) => listener({ matches: next })) })
    },
    restore() {
      if (original) window.matchMedia = original
      else delete window.matchMedia
    },
  }
}
