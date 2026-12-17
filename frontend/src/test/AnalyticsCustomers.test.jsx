import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CustomerSegmentsPage from '../pages/analytics/CustomerSegmentsPage'
import * as analyticsApi from '../api/analytics'

vi.mock('../api/analytics')

const RFM = {
  as_of: '2026-12-17', days: 365,
  rows: [
    { customer: { id: 7, name: 'Sharma Traders' }, last_purchase: '2026-12-10', recency_days: 7, frequency: 24, monetary: '182000.00', r: 5, f: 4, m: 3, segment: 'champion' },
    { customer: { id: 8, name: 'Ravi Stores' }, last_purchase: '2026-01-02', recency_days: 349, frequency: 2, monetary: '900.00', r: 1, f: 1, m: 1, segment: 'dormant' },
  ],
  segments: { champion: 1, regular: 0, at_risk: 0, occasional: 0, dormant: 1 },
  totals: { customers: 2 },
  enough_data: true,
}

const RISK = {
  as_of: '2026-12-17', recent_weeks: 8, drop_pct: 50,
  rows: [{
    customer: { id: 9, name: 'Gupta Hardware' }, last_purchase: '2026-09-30', days_since_last: 78,
    baseline: { weeks: '26.0', orders: 18, orders_per_week: '0.69', value_per_week: '4200.00' },
    recent: { orders: 1, orders_per_week: '0.13', value_per_week: '500.00' },
    order_drop_pct: '81.9', value_drop_pct: '88.1', reasons: ['orders', 'value'],
  }],
  counts: { at_risk: 1, ok: 12, building_baseline: 2 },
  enough_data: true,
}

const renderPage = () => render(<MemoryRouter><CustomerSegmentsPage /></MemoryRouter>)

describe('CustomerSegmentsPage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    analyticsApi.fetchCustomerRfm.mockResolvedValue(RFM)
    analyticsApi.fetchCustomersAtRisk.mockResolvedValue(RISK)
  })

  it('renders segment counts and customer rows', async () => {
    renderPage()
    const link = await screen.findByRole('link', { name: 'Sharma Traders' })
    expect(link).toHaveAttribute('href', '/customers/7')
    expect(screen.getByText('R 5 · F 4 · M 3')).toBeInTheDocument()
    expect(screen.getByText('₹1,82,000.00')).toBeInTheDocument()
    const champion = screen.getByRole('button', { name: /Champion/ })
    expect(within(champion).getByText('1')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(5)
  })

  it('filters by segment card and resets with Show all', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('link', { name: 'Sharma Traders' })
    await user.click(screen.getByRole('button', { name: /Dormant/ }))
    expect(screen.getByRole('button', { name: /Dormant/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('link', { name: 'Sharma Traders' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ravi Stores' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.getByRole('link', { name: 'Sharma Traders' })).toBeInTheDocument()
  })

  it('refetches when the window changes', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('link', { name: 'Sharma Traders' })
    expect(analyticsApi.fetchCustomerRfm).toHaveBeenCalledWith({ days: 365 })
    await user.selectOptions(screen.getByLabelText('Look back'), '90')
    await waitFor(() => expect(analyticsApi.fetchCustomerRfm).toHaveBeenLastCalledWith({ days: 90 }))
  })

  it('renders at-risk reasons as sentences and a summary', async () => {
    renderPage()
    expect(await screen.findByRole('link', { name: 'Gupta Hardware' })).toHaveAttribute('href', '/customers/9')
    expect(screen.getByText('Orders down 81.9% (0.13/week now vs 0.69/week usual)')).toBeInTheDocument()
    expect(screen.getByText(/Spend down 88.1%/)).toBeInTheDocument()
    expect(screen.getByText('1 customer buying less than usual · 2 still building a baseline')).toBeInTheDocument()
    expect(screen.getByText('₹4,200.00')).toBeInTheDocument()
  })

  it('refetches at-risk when the comparison changes', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('link', { name: 'Gupta Hardware' })
    await user.selectOptions(screen.getByLabelText('Compare the last'), '12')
    await user.selectOptions(screen.getByLabelText('Drop of'), '70')
    await waitFor(() => expect(analyticsApi.fetchCustomersAtRisk).toHaveBeenLastCalledWith({ recentWeeks: 12, dropPct: 70 }))
  })

  it('shows notices when there is not enough data', async () => {
    analyticsApi.fetchCustomerRfm.mockResolvedValue({ ...RFM, enough_data: false })
    analyticsApi.fetchCustomersAtRisk.mockResolvedValue({ ...RISK, rows: [], enough_data: false })
    renderPage()
    expect(await screen.findByText('Scores mean more once you have at least 5 customers with purchases.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sharma Traders' })).toBeInTheDocument()
    expect(await screen.findByText('Needs about 12 weeks of sales history before it can compare.')).toBeInTheDocument()
  })

  it('shows the empty at-risk message', async () => {
    analyticsApi.fetchCustomersAtRisk.mockResolvedValue({ ...RISK, rows: [], counts: { at_risk: 0, ok: 5, building_baseline: 0 } })
    renderPage()
    expect(await screen.findByText('No one is buying noticeably less than usual.')).toBeInTheDocument()
  })

  it('shows errors for each section independently', async () => {
    analyticsApi.fetchCustomersAtRisk.mockRejectedValue({ response: { status: 403 } })
    renderPage()
    expect(await screen.findByText('You do not have permission to view insights.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sharma Traders' })).toBeInTheDocument()
  })

  it('explains how segments work', async () => {
    renderPage()
    await screen.findByRole('link', { name: 'Sharma Traders' })
    expect(screen.getByText('How segments work')).toBeInTheDocument()
  })
})
