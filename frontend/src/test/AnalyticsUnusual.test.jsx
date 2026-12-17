import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UnusualEntriesPage from '../pages/analytics/UnusualEntriesPage'
import * as analyticsApi from '../api/analytics'

vi.mock('../api/analytics')

const FLAGS = [
  { type: 'price', direction: 'low', invoice: { id: 10, number: 'INV-10', date: '2026-12-02' }, customer: null, product: { id: 3, name: 'Widget', unit: 'piece' }, line_id: 55, value: '40.00', usual: {}, score: '4.2', reason: 'Sold at ₹40.00 per piece; usually ₹50.00 (₹48.00–₹52.00 typical).' },
  { type: 'order_size', direction: 'high', invoice: { id: 11, number: 'INV-11', date: '2026-12-03' }, customer: { id: 4, name: 'Sharma Traders' }, product: null, line_id: null, value: '92000.00', usual: {}, score: '6.0', reason: 'Bill of ₹92,000.00; this customer usually spends ₹12,500.00.' },
]
const DATA = {
  from: '2026-11-18', to: '2026-12-17', sensitivity: '3.0', type: null, flags: FLAGS,
  counts: { price: 1, quantity: 0, order_size: 1, total: 2 }, checked: { lines: 340, invoices: 120 }, enough_data: true,
}
const wrap = () => render(<MemoryRouter><UnusualEntriesPage /></MemoryRouter>)
const last = () => analyticsApi.fetchAnomalies.mock.calls.at(-1)[0]

describe('UnusualEntriesPage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    analyticsApi.fetchAnomalies.mockResolvedValue(DATA)
  })

  it('renders flags, links, walk-in label and metrics', async () => {
    wrap()
    expect(await screen.findByText(FLAGS[0].reason)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'INV-10' })).toHaveAttribute('href', '/invoices/10')
    expect(screen.getByText('Walk-in')).toBeInTheDocument()
    expect(screen.getByText('Sharma Traders')).toBeInTheDocument()
    expect(screen.getByText('Score 4.2')).toBeInTheDocument()
    expect(screen.getByText('340')).toBeInTheDocument()
    expect(screen.getByText('120')).toBeInTheDocument()
  })

  it('refetches with the chosen type', async () => {
    wrap()
    await screen.findByText(FLAGS[0].reason)
    expect(last().type).toBe('')
    await userEvent.click(screen.getByRole('button', { name: /Bill size/ }))
    await waitFor(() => expect(last().type).toBe('order_size'))
  })

  it('refetches with the chosen sensitivity', async () => {
    wrap()
    await screen.findByText(FLAGS[0].reason)
    await userEvent.selectOptions(screen.getByLabelText(/Sensitivity/), '5')
    await waitFor(() => expect(last().sensitivity).toBe(5))
  })

  it('shows the cap note', async () => {
    analyticsApi.fetchAnomalies.mockResolvedValue({ ...DATA, counts: { ...DATA.counts, total: 350 } })
    wrap()
    expect(await screen.findByText('Showing the 2 strongest of 350 flags.')).toBeInTheDocument()
  })

  it('shows the empty state', async () => {
    analyticsApi.fetchAnomalies.mockResolvedValue({ ...DATA, flags: [], counts: { price: 0, quantity: 0, order_size: 0, total: 0 } })
    wrap()
    expect(await screen.findByText('Nothing unusual in this period.')).toBeInTheDocument()
  })

  it('shows not-enough-data', async () => {
    analyticsApi.fetchAnomalies.mockResolvedValue({ ...DATA, flags: [], enough_data: false })
    wrap()
    expect(await screen.findByText(/Not enough history yet/)).toBeInTheDocument()
  })

  it('shows the forbidden message', async () => {
    analyticsApi.fetchAnomalies.mockRejectedValue({ response: { status: 403 } })
    wrap()
    expect(await screen.findByText(/do not have permission to view insights/i)).toBeInTheDocument()
  })

  it('never says AI or anomaly', async () => {
    const { container } = wrap()
    await screen.findByText(FLAGS[0].reason)
    expect(container.textContent).not.toMatch(/\bAI\b|anomal/i)
  })
})
