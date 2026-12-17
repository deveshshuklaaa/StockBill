import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ReorderPage from '../pages/analytics/ReorderPage'
import * as analyticsApi from '../api/analytics'
import * as warehousesApi from '../api/warehouses'

vi.mock('../api/analytics')
vi.mock('../api/warehouses')

const row = (id, name, over = {}) => ({
  product: { id, name, category: 'Hardware', unit: 'piece' },
  supplier: { id: 2, name: 'Acme Supply' },
  on_hand: '4.000', avg_daily_sales: '1.250', effective_days: 90, sales_days: 31,
  lead_time_days: 12, lead_time_source: 'purchase_history',
  safety_stock: '8.750', reorder_point: '23.750', low_stock_threshold: '10.000',
  suggested_qty: '57.000', days_of_cover: 3, stockouts: 2, ...over,
})

const REPORT = {
  as_of: '2026-12-17', warehouse: null,
  params: { days: 90, safety_days: 7, cover_days: 30, default_lead_days: 7 },
  formula: 'reorder point = max(...)',
  rows: [
    row(1, 'Bolt'),
    row(2, 'Nut', { supplier: { id: 3, name: 'Zed Traders' }, on_hand: '0.000', days_of_cover: 0, lead_time_source: 'default', suggested_qty: '10.000' }),
    row(3, 'Washer', { supplier: null, days_of_cover: null, avg_daily_sales: '0.000' }),
  ],
  counts: { listed: 3, out_of_stock: 1, estimated_lead_time: 2 },
  enough_data: true,
}

const wrap = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>)
const table = () => screen.getByRole('table')

describe('ReorderPage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    warehousesApi.fetchWarehouses.mockResolvedValue([{ id: 3, name: 'Main' }])
    analyticsApi.fetchReorder.mockResolvedValue(REPORT)
  })

  it('renders rows and metrics with trimmed quantities and units', async () => {
    const { container } = wrap(<ReorderPage />)
    expect(await within(await screen.findByRole('table')).findByText('Bolt')).toBeInTheDocument()
    expect(screen.getByText('Listed').nextSibling).toHaveTextContent('3')
    expect(screen.getByText('Lead time from purchase history')).toBeInTheDocument()
    expect(within(table()).getAllByText('57 piece').length).toBeGreaterThan(0)
    expect(within(table()).getAllByText('1.25').length).toBeGreaterThan(0)
    expect(within(table()).getAllByText('est.').length).toBeGreaterThan(0)
    expect(within(table()).getByText('default')).toBeInTheDocument()
    expect(container.textContent).not.toContain('₹')
    expect(screen.getByText('How this is worked out')).toBeInTheDocument()
  })

  it('shows a dash for null days of cover and Out for no stock', async () => {
    wrap(<ReorderPage />)
    await screen.findByRole('table')
    const nut = within(table()).getByText('Nut').closest('tr')
    expect(within(nut).getByText('Out')).toBeInTheDocument()
    const washer = within(table()).getByText('Washer').closest('tr')
    expect(within(washer).getAllByText('—').length).toBeGreaterThan(0)
  })

  it('narrows rows with the supplier filter', async () => {
    wrap(<ReorderPage />)
    await screen.findByRole('table')
    await userEvent.selectOptions(screen.getByLabelText('Supplier'), 'Zed Traders')
    expect(within(table()).queryByText('Bolt')).not.toBeInTheDocument()
    expect(within(table()).getByText('Nut')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Supplier'), 'No supplier')
    expect(within(table()).getByText('Washer')).toBeInTheDocument()
    expect(within(table()).queryByText('Nut')).not.toBeInTheDocument()
  })

  it('falls back to all suppliers when the picked one disappears after a refetch', async () => {
    wrap(<ReorderPage />)
    await screen.findByRole('table')
    await userEvent.selectOptions(screen.getByLabelText('Supplier'), 'Zed Traders')
    analyticsApi.fetchReorder.mockResolvedValue({ ...REPORT, rows: REPORT.rows.filter((r) => r.supplier?.name !== 'Zed Traders') })
    await userEvent.selectOptions(screen.getByLabelText('Sales window'), '180')
    expect(await within(table()).findByText('Bolt')).toBeInTheDocument()
    expect(screen.getByLabelText('Supplier')).toHaveValue('')
  })

  it('does not bring back a cleared supplier filter when that supplier reappears', async () => {
    wrap(<ReorderPage />)
    await screen.findByRole('table')
    await userEvent.selectOptions(screen.getByLabelText('Supplier'), 'Zed Traders')
    analyticsApi.fetchReorder.mockResolvedValue({ ...REPORT, rows: REPORT.rows.filter((r) => r.supplier?.name !== 'Zed Traders') })
    await userEvent.selectOptions(screen.getByLabelText('Sales window'), '180')
    expect(await within(table()).findByText('Bolt')).toBeInTheDocument()
    analyticsApi.fetchReorder.mockResolvedValue(REPORT)
    await userEvent.selectOptions(screen.getByLabelText('Sales window'), '90')
    expect(await within(table()).findByText('Nut')).toBeInTheDocument()
    expect(within(table()).getByText('Bolt')).toBeInTheDocument()
    expect(screen.getByLabelText('Supplier')).toHaveValue('')
  })

  it('refetches when the sales window changes', async () => {
    wrap(<ReorderPage />)
    await screen.findByRole('table')
    expect(analyticsApi.fetchReorder.mock.calls[0][0]).toEqual({ days: 90, safetyDays: 7, coverDays: 30, warehouse: '' })
    await userEvent.selectOptions(screen.getByLabelText('Sales window'), '180')
    await waitFor(() => expect(analyticsApi.fetchReorder.mock.calls.at(-1)[0]).toMatchObject({ days: 180 }))
  })

  it('shows the empty state', async () => {
    analyticsApi.fetchReorder.mockResolvedValue({ ...REPORT, rows: [], counts: { listed: 0, out_of_stock: 0, estimated_lead_time: 0 } })
    wrap(<ReorderPage />)
    expect(await screen.findByText('Nothing needs reordering right now.')).toBeInTheDocument()
  })

  it('shows the not-enough-data note and still lists rows', async () => {
    analyticsApi.fetchReorder.mockResolvedValue({ ...REPORT, enough_data: false })
    wrap(<ReorderPage />)
    expect(await screen.findByText(/Not enough sales history yet/)).toBeInTheDocument()
    expect(within(table()).getByText('Bolt')).toBeInTheDocument()
  })

  it('shows the forbidden message on 403', async () => {
    analyticsApi.fetchReorder.mockRejectedValue({ response: { status: 403 } })
    wrap(<ReorderPage />)
    expect(await screen.findByText(/do not have permission to view reorder suggestions/i)).toBeInTheDocument()
  })
})
