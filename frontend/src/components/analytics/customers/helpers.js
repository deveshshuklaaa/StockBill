export function daysAgo(n) {
  if (n == null) return ''
  if (n === 0) return 'today'
  return `${n} ${n === 1 ? 'day' : 'days'} ago`
}

export const WINDOW_OPTIONS = [90, 180, 365, 730]
export const RECENT_WEEK_OPTIONS = [4, 8, 12, 26]
export const DROP_OPTIONS = [30, 50, 70]
