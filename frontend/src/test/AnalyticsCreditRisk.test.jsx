import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CustomerDetailPage from '../pages/CustomerDetailPage'
import MobileCustomerDetail from '../mobile/MobileCustomerDetail'
import CreditRiskPanel from '../components/analytics/credit-risk/CreditRiskPanel'
import * as customersApi from '../api/customers'
import { ToastProvider } from '../components/Toast'
import { ConfirmProvider } from '../hooks/useConfirm'

const useAuth = vi.hoisted(() => vi.fn())
vi.mock('../context/AuthContext', () => ({ useAuth }))
vi.mock('../api/analytics', () => ({ fetchCustomerInsights: vi.fn(), fetchCustomerCreditRisk: vi.fn() }))
vi.mock('recharts', async (orig) => ({
  ...(await orig()),
  ResponsiveContainer: ({ children }) => <div style={{ width: 800, height: 300 }}>{children}</div>,
}))

import { fetchCustomerCreditRisk, fetchCustomerInsights } from '../api/analytics'

const CUSTOMER = { id: 7, name: 'Sharma Traders', contact_info: '', credit_limit: '50000.00', credit_days: 30, is_active: true, outstanding_balance: '0.00', available_credit: '0.00' }
const REPORT = { customer_id: 7, customer_name: 'Sharma Traders', is_active: true, credit_limit: '0.00', outstanding_balance: '0.00', available_credit: '0.00', invoices: [], payments: [], statement: [], statement_closing_balance: '0.00' }

function risk(over = {}) {
  return {
    customer: { id: 7, name: 'Sharma Traders', credit_limit: '50000.00', credit_days: 30 },
    as_of: '2026-12-17',
    score: 72,
    band: 'high',
    enough_data: true,
    factors: {
      exposure: { value: '0.840', outstanding: '42000.00', credit_limit: '50000.00', source: 'limit' },
      overdue: { value: '0.400', invoices_due: 10, late_or_open: 4, due_value: '100000.00', late_value: '40000.00' },
      delay: { value: '0.750', avg_days_to_settle: '45.0', terms_days: 30, terms_source: 'customer' },
    },
    scored_invoices: 12,
    reasons: ['Owes 84% of the credit limit.', '4 of the last 10 credit bills were paid late or are still open.'],
    formula: 'score = 100 × cube root(exposure × overdue × delay); high ≥ 60, medium 35–59, low < 35',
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
  fetchCustomerCreditRisk.mockReset()
  fetchCustomerInsights.mockReset()
  fetchCustomerInsights.mockRejectedValue({ response: { status: 403 } })
  vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(CUSTOMER)
  vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(REPORT)
})

describe('credit risk panel', () => {
  it('shows band, score, reasons, factor tiles and the explainer', async () => {
    fetchCustomerCreditRisk.mockResolvedValue(risk())
    render(<CreditRiskPanel customerId="7" />)
    expect(await screen.findByRole('heading', { name: 'Credit risk' })).toBeInTheDocument()
    expect(screen.getByText('smart rules')).toBeInTheDocument()
    expect(screen.getByText('High risk')).toBeInTheDocument()
    expect(screen.getByText('Score 72 / 100')).toBeInTheDocument()
    expect(screen.getByText('Owes 84% of the credit limit.')).toBeInTheDocument()
    expect(screen.getByText('Credit used')).toBeInTheDocument()
    expect(screen.getByText(/₹42,000\.00 of ₹50,000\.00/)).toBeInTheDocument()
    expect(screen.getByText('4 of 10')).toBeInTheDocument()
    expect(screen.getByText('45.0 days')).toBeInTheDocument()
    expect(screen.getByText('terms: 30 days')).toBeInTheDocument()
    expect(screen.getByText('How this is worked out')).toBeInTheDocument()
    expect(screen.getByText(/cube root/)).toBeInTheDocument()
    expect(screen.getByText('Shown for information only. It never blocks or changes billing.')).toBeInTheDocument()
    expect(screen.queryByText(/\bAI\b/)).not.toBeInTheDocument()
    expect(fetchCustomerCreditRisk).toHaveBeenCalledWith('7')
  })

  it('shows "Not enough history" and no score for the unknown band', async () => {
    fetchCustomerCreditRisk.mockResolvedValue(risk({
      score: null, band: 'unknown', enough_data: false,
      reasons: ['Fewer than 3 credit bills in the last year.'],
      factors: {
        exposure: { value: '0.500', outstanding: '1000.00', credit_limit: '0.00', source: 'no_limit' },
        overdue: { value: null, invoices_due: 0, late_or_open: 0, due_value: '0.00', late_value: '0.00' },
        delay: { value: null, avg_days_to_settle: null, terms_days: 30, terms_source: 'default' },
      },
    }))
    render(<CreditRiskPanel customerId="7" />)
    expect(await screen.findByText('Not enough history')).toBeInTheDocument()
    expect(screen.queryByText(/Score/)).not.toBeInTheDocument()
    expect(screen.getByText('terms: 30 days (default terms)')).toBeInTheDocument()
  })

  it('says "No limit set" when the customer has no credit limit', async () => {
    fetchCustomerCreditRisk.mockResolvedValue(risk({
      factors: {
        exposure: { value: '0.500', outstanding: '9000.00', credit_limit: '0.00', source: 'no_limit' },
        overdue: { value: '0.400', invoices_due: 10, late_or_open: 4, due_value: '1.00', late_value: '1.00' },
        delay: { value: '0.750', avg_days_to_settle: '45.0', terms_days: 30, terms_source: 'customer' },
      },
    }))
    render(<CreditRiskPanel customerId="7" />)
    expect(await screen.findByText('No limit set')).toBeInTheDocument()
    expect(screen.getByText(/Owes ₹9,000\.00/)).toBeInTheDocument()
  })

  it('renders nothing when the request fails', async () => {
    fetchCustomerCreditRisk.mockRejectedValue({ response: { status: 403 } })
    const { container } = render(<CreditRiskPanel customerId="7" />)
    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('credit risk on the customer page', () => {
  it('renders the panel for admins', async () => {
    setRole('admin')
    fetchCustomerCreditRisk.mockResolvedValue(risk())
    renderDesktop()
    expect(await screen.findByRole('heading', { name: 'Credit risk' }, { timeout: 8000 })).toBeInTheDocument()
  })

  it('does not render or request the panel for staff', async () => {
    setRole('staff')
    renderDesktop()
    await screen.findByText('Back')
    await waitFor(() => expect(customersApi.fetchCustomerReport).toHaveBeenCalled())
    expect(fetchCustomerCreditRisk).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Credit risk' })).not.toBeInTheDocument()
  })
})

describe('credit risk badge (mobile)', () => {
  it('shows the badge for admins on the high band', async () => {
    setRole('admin')
    fetchCustomerCreditRisk.mockResolvedValue(risk({ band: 'high' }))
    renderMobile()
    expect(await screen.findByText('High risk')).toBeInTheDocument()
  })

  it('does not show a badge for the low band', async () => {
    setRole('admin')
    fetchCustomerCreditRisk.mockResolvedValue(risk({ band: 'low', score: 10 }))
    renderMobile()
    await screen.findByText('Sharma Traders')
    await waitFor(() => expect(fetchCustomerCreditRisk).toHaveBeenCalled())
    expect(screen.queryByText('Low risk')).not.toBeInTheDocument()
    expect(screen.queryByText('High risk')).not.toBeInTheDocument()
  })

  it('makes no request for staff', async () => {
    setRole('staff')
    renderMobile()
    await screen.findByText('Sharma Traders')
    expect(fetchCustomerCreditRisk).not.toHaveBeenCalled()
  })
})
