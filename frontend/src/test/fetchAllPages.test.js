import { describe, expect, it, vi } from 'vitest'
import { fetchAllPages } from '../api/client'

describe('fetchAllPages', () => {
  it('follows next links and concatenates every page at page_size 100', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ count: 3, next: 'p2', results: [{ id: 1 }, { id: 2 }] })
      .mockResolvedValueOnce({ count: 3, next: null, results: [{ id: 3 }] })
    const rows = await fetchAllPages(fetchPage, { is_active: true })
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3])
    expect(fetchPage).toHaveBeenNthCalledWith(1, { is_active: true, page: 1, page_size: 100 })
    expect(fetchPage).toHaveBeenNthCalledWith(2, { is_active: true, page: 2, page_size: 100 })
  })

  it('returns a bare array response as-is', async () => {
    const fetchPage = vi.fn().mockResolvedValue([{ id: 7 }])
    await expect(fetchAllPages(fetchPage)).resolves.toEqual([{ id: 7 }])
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })
})
