import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ReceivablesPage from '../pages/analytics/ReceivablesPage'
import DeadStockPage from '../pages/analytics/DeadStockPage'
import * as analyticsApi from '../api/analytics'
import * as warehousesApi from '../api/warehouses'

vi.mock('recharts', async (orig) => ({
  ...(await orig()),
  ResponsiveContainer: ({ children }) => <div style={{ width: 800, height: 300 }}>{children}</div>,
}))
vi.mock('../api/analytics')
vi.mock('../api/warehouses')

const AGING = {
  as_of: '2026-12-17',
  buckets: [
    { key: 'opening', amount: '500.00' }, { key: '0-30', amount: '1000.00' }, { key: '31-60', amount: '800.00' },
    { key: '61-90', amount: '300.00' }, { key: '90+', amount: '200.00' },
  ],
  total_outstanding: '2800.00', total_overdue: '1100.00', advances: '150.00',
  customers: [
    { id: 5, name: 'Sharma Traders', credit_limit: '2000.00', credit_days: 30, opening: '500.00', b0_30: '1000.00', b31_60: '800.00', b61_90: '300.00', b90_plus: '200.00', total: '2800.00', overdue: '1100.00', oldest_open_date: '2026-08-02', over_limit: true },
    { id: 6, name: 'Ravi Stores', credit_limit: '0.00', credit_days: 0, opening: '0.00', b0_30: '10.00', b31_60: '0.00', b61_90: '0.00', b90_plus: '0.00', total: '10.00', overdue: null, oldest_open_date: null, over_limit: false },
  ],
  dso: { days: 90, value: '41.3', credit_sales: '5000.00' },
  check: { customer_balance_total: '2650.00', aging_net_total: '2650.00', difference: '0.00' },
}

const DEAD = {
  as_of: '2026-12-17', days: 90, warehouse: null,
  rows: [
    { product: { id: 3, name: 'Old Widget', category: 'Hardware' }, qty_on_hand: '12.000', stock_value: '1200.50', last_sold: null, days_since_sale: null, stocked_since: '2026-03-01' },
    { product: { id: 4, name: 'Slow Gadget', category: null }, qty_on_hand: '3.000', stock_value: '300.00', last_sold: '2026-07-01', days_since_sale: 169, stocked_since: '2026-01-05' },
  ],
  totals: { count: 2, stock_value: '1500.50', inventory_value: '12000.00', share_pct: '12.5' },
  notes: ['Products without warehouse balances are not included.'],
}

const wrap = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>)

describe('ReceivablesPage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    analyticsApi.fetchReceivablesAging.mockResolvedValue(AGING)
  })

  it('renders metrics, chart, rows, badge and reconciliation', async () => {
    const { container } = wrap(<ReceivablesPage />)
    expect(await screen.findByText('As of 17 Dec 2026')).toBeInTheDocument()
    expect(screen.getAllByText('₹2,800.00').length).toBeGreaterThan(0)
    expect(screen.getByText('₹1,100.00', { selector: '.metric-value' })).toBeInTheDocument()
    expect(screen.getByText('₹150.00')).toBeInTheDocument()
    expect(screen.getByText('41.3 days')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /receivables aging chart/i })).toBeInTheDocument()
    expect(container.querySelector('.aging-chart')).not.toBeNull()
    const link = screen.getByRole('link', { name: 'Sharma Traders' })
    expect(link).toHaveAttribute('href', '/customers/5')
    expect(screen.getByText('Over limit')).toBeInTheDocument()
    expect(screen.getAllByText('Over limit')).toHaveLength(1)
    expect(within(screen.getByRole('table')).getByText('2 Aug 2026')).toBeInTheDocument()
    expect(screen.getByText(/Matches customer balances/)).toBeInTheDocument()
  })

  it('warns when the reconciliation differs', async () => {
    analyticsApi.fetchReceivablesAging.mockResolvedValue({ ...AGING, check: { ...AGING.check, difference: '12.50' } })
    wrap(<ReceivablesPage />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('₹12.50')
    expect(screen.queryByText(/Matches customer balances/)).not.toBeInTheDocument()
  })

  it('shows a dash for DSO when null', async () => {
    analyticsApi.fetchReceivablesAging.mockResolvedValue({ ...AGING, dso: { days: 90, value: null, credit_sales: '0.00' } })
    wrap(<ReceivablesPage />)
    expect(await screen.findByText('needs credit sales in the period')).toBeInTheDocument()
  })

  it('refetches when the DSO period changes', async () => {
    wrap(<ReceivablesPage />)
    await screen.findByText('As of 17 Dec 2026')
    expect(analyticsApi.fetchReceivablesAging.mock.calls[0][0]).toEqual({ dsoDays: 90 })
    await userEvent.selectOptions(screen.getByLabelText('DSO period'), '180')
    await waitFor(() => expect(analyticsApi.fetchReceivablesAging.mock.calls.at(-1)[0]).toEqual({ dsoDays: 180 }))
  })

  it('shows the empty state when nobody owes money', async () => {
    analyticsApi.fetchReceivablesAging.mockResolvedValue({ ...AGING, customers: [] })
    wrap(<ReceivablesPage />)
    expect(await screen.findByText(/No customers owe money/)).toBeInTheDocument()
  })

  it('shows an error when loading fails', async () => {
    analyticsApi.fetchReceivablesAging.mockRejectedValue({ response: { status: 403 } })
    wrap(<ReceivablesPage />)
    expect(await screen.findByText(/do not have permission to view insights/i)).toBeInTheDocument()
  })
})

describe('DeadStockPage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    warehousesApi.fetchWarehouses.mockResolvedValue([{ id: 3, name: 'Main' }])
    analyticsApi.fetchDeadStock.mockResolvedValue(DEAD)
  })

  it('renders metrics, rows, Never and notes', async () => {
    wrap(<DeadStockPage />)
    expect(await screen.findByText('Old Widget')).toBeInTheDocument()
    expect(screen.getByText('Never')).toBeInTheDocument()
    expect(screen.getByText('1 Jul 2026')).toBeInTheDocument()
    expect(screen.getByText('₹1,500.50')).toBeInTheDocument()
    expect(screen.getByText('12.5%')).toBeInTheDocument()
    expect(screen.getByText('Products without warehouse balances are not included.')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'All sellable warehouses' })).toBeInTheDocument()
  })

  it('shows the empty state', async () => {
    analyticsApi.fetchDeadStock.mockResolvedValue({ ...DEAD, rows: [], totals: { count: 0, stock_value: '0.00', inventory_value: '0.00', share_pct: null }, notes: [] })
    wrap(<DeadStockPage />)
    expect(await screen.findByText('No dead stock — everything in stock has sold in the last 90 days.')).toBeInTheDocument()
  })

  it('refetches when days or warehouse change', async () => {
    wrap(<DeadStockPage />)
    await screen.findByText('Old Widget')
    expect(analyticsApi.fetchDeadStock.mock.calls[0][0]).toEqual({ days: 90, warehouse: '' })
    await userEvent.selectOptions(screen.getByLabelText('No sale in'), '180')
    await waitFor(() => expect(analyticsApi.fetchDeadStock.mock.calls.at(-1)[0]).toEqual({ days: 180, warehouse: '' }))
    await userEvent.selectOptions(screen.getByLabelText('Warehouse'), '3')
    await waitFor(() => expect(analyticsApi.fetchDeadStock.mock.calls.at(-1)[0]).toEqual({ days: 180, warehouse: '3' }))
  })

  it('shows an error when loading fails', async () => {
    analyticsApi.fetchDeadStock.mockRejectedValue({ response: { status: 403 } })
    wrap(<DeadStockPage />)
    expect(await screen.findByText(/do not have permission to view insights/i)).toBeInTheDocument()
  })
})
