import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CustomerDetailPage from '../pages/CustomerDetailPage'
import MobileCustomerDetail from '../mobile/MobileCustomerDetail'
import * as customersApi from '../api/customers'
import { ToastProvider } from '../components/Toast'
import { ConfirmProvider } from '../hooks/useConfirm'

const useAuth = vi.hoisted(() => vi.fn())
vi.mock('../context/AuthContext', () => ({ useAuth }))
vi.mock('../api/analytics', () => ({ fetchCustomerInsights: vi.fn(), fetchCustomerCreditRisk: vi.fn(() => Promise.reject(new Error('n/a'))) }))
// ResponsiveContainer measures 0x0 in jsdom; give it a fixed size.
vi.mock('recharts', async (orig) => ({
  ...(await orig()),
  ResponsiveContainer: ({ children }) => <div style={{ width: 800, height: 300 }}>{children}</div>,
}))

import { fetchCustomerInsights } from '../api/analytics'

const CUSTOMER = { id: 7, name: 'Sharma Traders', contact_info: '', credit_limit: '0.00', credit_days: 30, is_active: true, outstanding_balance: '0.00', available_credit: '0.00' }
const REPORT = { customer_id: 7, customer_name: 'Sharma Traders', is_active: true, credit_limit: '0.00', outstanding_balance: '0.00', available_credit: '0.00', invoices: [], payments: [], statement: [], statement_closing_balance: '0.00' }

function insights(over = {}) {
  return {
    as_of: '2026-12-17',
    customer: { id: 7, name: 'Sharma Traders', credit_days: 30, is_active: true },
    orders: { total: 40, last_365: 24, first_purchase: '2025-03-02', last_purchase: '2026-12-10', avg_days_between: '16.4' },
    payments: { avg_days_to_pay: '41.5', payments_counted: 18 },
    mix: { cash: { invoices: 4, value: '12000.00' }, credit: { invoices: 20, value: '170000.00' }, credit_share_pct: '93.4' },
    trend: [{ period: '2026-01-01', value: '15000.00' }, { period: '2026-02-01', value: '9000.00' }],
    rfm: { segment: 'champion' },
    at_risk: { status: 'at_risk', order_drop_pct: '81.9', value_drop_pct: '88.1', reasons: ['orders', 'value'] },
    enough_data: true,
    ...over,
  }
}

function setRole(role) {
  useAuth.mockImplementation(() => ({ user: { id: 1, role }, token: 't', loading: false }))
}

function renderDesktop() {
  return render(<ToastProvider><ConfirmProvider>
    <MemoryRouter initialEntries={['/customers/7']}>
      <Routes><Route path="/customers/:id" element={<CustomerDetailPage />} /></Routes>
    </MemoryRouter>
  </ConfirmProvider></ToastProvider>)
}

function renderMobile() {
  return render(<ToastProvider><MemoryRouter initialEntries={['/customers/7']}>
    <Routes><Route path="/customers/:id" element={<MobileCustomerDetail />} /></Routes>
  </MemoryRouter></ToastProvider>)
}

beforeEach(() => {
  vi.restoreAllMocks()
  fetchCustomerInsights.mockReset()
  vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(CUSTOMER)
  vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(REPORT)
})

describe('customer insights panel (desktop)', () => {
  it('shows segment, at-risk badge, reasons and stats for admins', async () => {
    setRole('admin')
    fetchCustomerInsights.mockResolvedValue(insights())
    renderDesktop()
    expect(await screen.findByRole('heading', { name: 'Insights' }, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByText('Champion')).toBeInTheDocument()
    expect(screen.getByText('Buying less than usual')).toBeInTheDocument()
    expect(screen.getByText('Orders down 81.9%')).toBeInTheDocument()
    expect(screen.getByText('Spend down 88.1%')).toBeInTheDocument()
    expect(screen.getByText('24')).toBeInTheDocument()
    expect(screen.getByText('16.4')).toBeInTheDocument()
    expect(screen.getByText(/41\.5/)).toBeInTheDocument()
    expect(screen.getByText('terms: 30 days')).toBeInTheDocument()
    expect(screen.getByText('93.4%')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /per month/i })).toBeInTheDocument()
    expect(fetchCustomerInsights).toHaveBeenCalledWith('7')
  })

  it('makes no insights request for staff', async () => {
    setRole('staff')
    renderDesktop()
    await screen.findByText('Back')
    await waitFor(() => expect(customersApi.fetchCustomerReport).toHaveBeenCalled())
    expect(fetchCustomerInsights).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Insights' })).not.toBeInTheDocument()
  })

  it('notes a building baseline and shows dashes for nulls', async () => {
    setRole('admin')
    fetchCustomerInsights.mockResolvedValue(insights({
      at_risk: { status: 'building_baseline', order_drop_pct: null, value_drop_pct: null, reasons: [] },
      orders: { total: 3, last_365: 3, first_purchase: null, last_purchase: null, avg_days_between: null },
    }))
    renderDesktop()
    expect(await screen.findByText('Not enough history yet to compare with usual buying')).toBeInTheDocument()
    expect(screen.queryByText('Buying less than usual')).not.toBeInTheDocument()
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
  })

  it('shows the placeholder instead of the chart when data is thin', async () => {
    setRole('admin')
    fetchCustomerInsights.mockResolvedValue(insights({ enough_data: false }))
    renderDesktop()
    expect(await screen.findByText(/Not enough data yet/)).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /per month/i })).not.toBeInTheDocument()
  })

  it('renders no error banner when the request fails', async () => {
    setRole('admin')
    fetchCustomerInsights.mockRejectedValue({ response: { status: 403 } })
    renderDesktop()
    await waitFor(() => expect(fetchCustomerInsights).toHaveBeenCalled())
    await screen.findByText('Back')
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Insights' })).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('customer insights badges (mobile)', () => {
  it('shows segment and buying-less badges for admins', async () => {
    setRole('admin')
    fetchCustomerInsights.mockResolvedValue(insights())
    renderMobile()
    expect(await screen.findByText('Champion')).toBeInTheDocument()
    expect(screen.getByText('Buying less than usual')).toBeInTheDocument()
  })

  it('makes no insights request for staff', async () => {
    setRole('staff')
    renderMobile()
    await screen.findByText('Sharma Traders')
    expect(fetchCustomerInsights).not.toHaveBeenCalled()
  })
})
