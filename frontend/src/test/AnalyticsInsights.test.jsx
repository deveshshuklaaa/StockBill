import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import InsightsPage from '../pages/analytics/InsightsPage'
import * as analyticsApi from '../api/analytics'
import * as warehousesApi from '../api/warehouses'
import { compactMoney, formatPeriod } from '../components/analytics/SalesTrendChart'

// ResponsiveContainer measures 0x0 in jsdom; give it a fixed size.
vi.mock('recharts', async (orig) => ({
  ...(await orig()),
  ResponsiveContainer: ({ children }) => <div style={{ width: 800, height: 300 }}>{children}</div>,
}))
vi.mock('../api/analytics')
vi.mock('../api/warehouses')

const POINTS = [
  { period: '2026-12-01', revenue: '15230.00', taxable: '12906.78', tax: '2323.22', qty: '41.000', invoice_count: 6, credit_notes: '0.00' },
  { period: '2026-12-08', revenue: '20000.00', taxable: '16949.15', tax: '3050.85', qty: '50.000', invoice_count: 4, credit_notes: '0.00' },
]
const REPORT = {
  from: '2026-09-18', to: '2026-12-16', granularity: 'week', warehouse: null, basis: 'x',
  points: POINTS,
  totals: { revenue: '35230.00', taxable: '29855.93', tax: '5374.07', qty: '91.000', invoice_count: 10, credit_notes: '0.00' },
  enough_data: true,
}

function renderPage() {
  return render(<MemoryRouter><InsightsPage /></MemoryRouter>)
}

describe('InsightsPage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    warehousesApi.fetchWarehouses.mockResolvedValue([{ id: 3, name: 'Main' }])
    analyticsApi.fetchSalesTrend.mockResolvedValue(REPORT)
  })

  it('renders metric totals and the chart container', async () => {
    const { container } = renderPage()
    expect(await screen.findByText('₹35,230.00')).toBeInTheDocument()
    expect(screen.getByText('₹29,855.93')).toBeInTheDocument()
    expect(screen.getByText('₹5,374.07')).toBeInTheDocument()
    expect(screen.getByText('10')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /sales trend chart/i })).toBeInTheDocument()
    expect(container.querySelector('.trend-chart')).not.toBeNull()
    expect(screen.queryByText(/Not enough data yet/)).not.toBeInTheDocument()
  })

  it('shows the placeholder when enough_data is false', async () => {
    analyticsApi.fetchSalesTrend.mockResolvedValue({ ...REPORT, enough_data: false })
    renderPage()
    expect(await screen.findByText(/Not enough data yet/)).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /sales trend chart/i })).not.toBeInTheDocument()
  })

  it('shows an error message when loading fails', async () => {
    analyticsApi.fetchSalesTrend.mockRejectedValue({ response: { status: 403 } })
    renderPage()
    expect(await screen.findByText(/do not have permission to view insights/i)).toBeInTheDocument()
  })

  it('sends granularity only when not Auto', async () => {
    renderPage()
    await screen.findByText('₹35,230.00')
    expect(analyticsApi.fetchSalesTrend.mock.calls[0][0].granularity).toBe('')

    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'month')
    await userEvent.click(screen.getByRole('button', { name: /apply/i }))
    await waitFor(() => expect(analyticsApi.fetchSalesTrend.mock.calls.at(-1)[0].granularity).toBe('month'))

    await userEvent.selectOptions(screen.getByLabelText('Group by'), '')
    await userEvent.click(screen.getByRole('button', { name: /apply/i }))
    await waitFor(() => expect(analyticsApi.fetchSalesTrend.mock.calls.at(-1)[0].granularity).toBe(''))
  })
})

describe('chart formatters', () => {
  it('formats periods per granularity', () => {
    expect(formatPeriod('2026-12-17', 'day')).toBe('17 Dec')
    expect(formatPeriod('2026-12-15', 'week')).toBe('w/c 15 Dec')
    expect(formatPeriod('2026-12-01', 'month')).toBe('Dec 2026')
  })
  it('compacts rupees', () => {
    expect(compactMoney(120000)).toBe('₹1.2L')
    expect(compactMoney(15000)).toBe('₹15k')
    expect(compactMoney(900)).toBe('₹900')
  })
})
