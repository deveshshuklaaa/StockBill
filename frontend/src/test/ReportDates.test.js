// Report date helpers use the local calendar day. toISOString() is UTC, and
// in IST (UTC+05:30) local midnight on the 1st is still the previous day in
// UTC, so a UTC-based "start of month" would land on the month before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { daysAgo, localDateString, startOfMonth, today } from '../components/ReportsShared'

const originalTz = process.env.TZ

describe('report date helpers in IST', () => {
  beforeEach(() => {
    process.env.TZ = 'Asia/Kolkata'
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    process.env.TZ = originalTz
  })

  it('startOfMonth is the local 1st, not the last day of the previous month', () => {
    vi.setSystemTime(new Date('2026-12-15T10:00:00+05:30'))
    expect(startOfMonth()).toBe('2026-12-01')
    // The naive UTC version would have produced 2026-11-30 here.
    const d = new Date()
    expect(new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10)).toBe('2026-11-30')
  })

  it('today and startOfMonth agree just after local midnight on the 1st', () => {
    vi.setSystemTime(new Date('2026-12-01T00:30:00+05:30'))
    expect(today()).toBe('2026-12-01')
    expect(startOfMonth()).toBe('2026-12-01')
  })

  it('handles January and pads single-digit months and days', () => {
    vi.setSystemTime(new Date('2027-01-09T23:59:00+05:30'))
    expect(startOfMonth()).toBe('2027-01-01')
    expect(today()).toBe('2027-01-09')
    expect(localDateString(new Date(2027, 2, 5))).toBe('2027-03-05')
  })

  it('daysAgo stays exported and uses local days', () => {
    vi.setSystemTime(new Date('2026-12-01T02:00:00+05:30'))
    expect(daysAgo(1)).toBe('2026-11-30')
  })
})
