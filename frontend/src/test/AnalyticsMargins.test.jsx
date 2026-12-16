import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MarginsPage from '../pages/analytics/MarginsPage'
import TopMoversPage from '../pages/analytics/TopMoversPage'
import * as analyticsApi from '../api/analytics'
import * as warehousesApi from '../api/warehouses'

vi.mock('recharts', async (orig) => ({
  ...(await orig()),
  ResponsiveContainer: ({ children }) => <div style={{ width: 800, height: 300 }}>{children}</div>,
}))
vi.mock('../api/analytics')
vi.mock('../api/warehouses')

const MARGINS = {
  from: '2026-11-18', to: '2026-12-17', by: 'product', sort: 'margin', warehouse: null,
  rows: [
    { key: { id: 1, name: 'Widget' }, revenue: '1000.00', cogs: '700.00', margin: '300.00', margin_pct: '30.0', markup_pct: '42.9', qty: '10.000' },
    { key: { id: 2, name: 'Gadget' }, revenue: '500.00', cogs: '600.00', margin: '-100.00', margin_pct: '-20.0', markup_pct: '-16.7', qty: '5.000' },
  ],
  totals: { revenue: '1500.00', cogs: '1300.00', margin: '200.00', margin_pct: '13.3', markup_pct: '15.4' },
}

const MOVERS = {
  from: '2026-11-18', to: '2026-12-17', metric: 'revenue', limit: 20, warehouse: null,
  rows: [
    { rank: 1, product: { id: 1, name: 'Widget' }, value: '5000.00', revenue: '5000.00', qty: '10.000', margin: '900.00', share_pct: '50.0', cumulative_pct: '50.0' },
    { rank: 2, product: { id: 2, name: 'Gadget' }, value: '3500.00', revenue: '3500.00', qty: '7.000', margin: '400.00', share_pct: '35.0', cumulative_pct: '85.0' },
    { rank: 3, product: { id: 3, name: 'Gizmo' }, value: '1500.00', revenue: '1500.00', qty: '3.000', margin: '100.00', share_pct: '15.0', cumulative_pct: '100.0' },
  ],
  total: '10000.00', pareto: { items_for_80pct: 2, total_items: 3 }, enough_data: true,
}

const wrap = (el) => render(<MemoryRouter>{el}</MemoryRouter>)

beforeEach(() => {
  vi.resetAllMocks()
  warehousesApi.fetchWarehouses.mockResolvedValue([{ id: 3, name: 'Main' }])
  analyticsApi.fetchMargins.mockResolvedValue(MARGINS)
  analyticsApi.fetchTopMovers.mockResolvedValue(MOVERS)
})

describe('MarginsPage', () => {
  it('renders totals, rows and flags negative margins', async () => {
    wrap(<MarginsPage />)
    expect(await screen.findByText('₹1,500.00')).toBeInTheDocument()
    expect(screen.getByText('₹1,300.00')).toBeInTheDocument()
    expect(screen.getByText('Markup 15.4%')).toBeInTheDocument()
    const table = screen.getByRole('table')
    expect(within(table).getByText('Widget')).toBeInTheDocument()
    const lossCell = within(table).getByText('−₹100.00', { exact: false })
    expect(lossCell.closest('td')).toHaveClass('neg')
    expect(within(table).getByText('(loss)')).toBeInTheDocument()
    // Two ranked rows: each list shows one, so they never repeat the same row.
    expect(screen.getByText('Top 1 by margin %')).toBeInTheDocument()
    expect(screen.getByText('Bottom 1 by margin %')).toBeInTheDocument()
  })

  it('sends the chosen View by on apply', async () => {
    wrap(<MarginsPage />)
    await screen.findByText('₹1,500.00')
    expect(analyticsApi.fetchMargins.mock.calls[0][0].by).toBe('product')
    await userEvent.selectOptions(screen.getByLabelText('View by'), 'customer')
    await userEvent.click(screen.getByRole('button', { name: /apply/i }))
    await waitFor(() => expect(analyticsApi.fetchMargins.mock.calls.at(-1)[0].by).toBe('customer'))
  })

  it('shows an error message when loading fails', async () => {
    analyticsApi.fetchMargins.mockRejectedValue({ response: { status: 403 } })
    wrap(<MarginsPage />)
    expect(await screen.findByText(/do not have permission to view insights/i)).toBeInTheDocument()
  })
})

describe('TopMoversPage', () => {
  it('renders the pareto headline and rows', async () => {
    wrap(<TopMoversPage />)
    expect(await screen.findByText('2 of 3 products make up 80% of revenue')).toBeInTheDocument()
    const table = screen.getByRole('table')
    expect(within(table).getByText('Gizmo')).toBeInTheDocument()
    expect(within(table).getByText('85.0%')).toBeInTheDocument()
    expect(screen.queryByText(/different units/i)).not.toBeInTheDocument()
  })

  it('shows the unit-mixing note for the quantity metric', async () => {
    analyticsApi.fetchTopMovers.mockResolvedValue({ ...MOVERS, metric: 'qty' })
    wrap(<TopMoversPage />)
    expect(await screen.findByText(/different units/i)).toBeInTheDocument()
  })

  it('shows the placeholder when enough_data is false', async () => {
    analyticsApi.fetchTopMovers.mockResolvedValue({ ...MOVERS, enough_data: false })
    wrap(<TopMoversPage />)
    expect(await screen.findByText(/Not enough data yet/)).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('shows an error message when loading fails', async () => {
    analyticsApi.fetchTopMovers.mockRejectedValue({ response: { status: 403 } })
    wrap(<TopMoversPage />)
    expect(await screen.findByText(/do not have permission to view insights/i)).toBeInTheDocument()
  })
})
