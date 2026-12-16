// Customer ledger: the back control returns to wherever the user came from
// (falling back to /customers), and the account statement has a from/to
// filter that defaults to the current financial year and re-fetches on change.

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CustomerDetailPage from '../pages/CustomerDetailPage'
import * as customersApi from '../api/customers'
import { startOfFinancialYear, today } from '../components/ReportsShared'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, username: 'tester', role: 'admin' }, token: 'tok', loading: false }),
}))

const DETAIL = {
  id: 21, name: 'Test Customer', contact_info: '', billing_address: '', state: '', state_code: '', pincode: '',
  customer_type: 'B2B', gst_registration_type: 'registered', gstin: '', credit_limit: '0.00',
  opening_balance: '0.00', is_regular: false, is_active: true, outstanding_balance: '720.00', available_credit: '0.00',
}

function reportFor({ from = null, to = null } = {}) {
  return {
    customer_id: 21, customer_name: 'Test Customer', is_active: true, credit_limit: '0.00',
    outstanding_balance: '720.00', available_credit: '0.00', invoices: [], payments: [],
    statement: [
      { date: '2026-11-10', reference: 'INV-A', type: 'INVOICE', debit: '300.00', credit: null, balance: '700.00' },
    ],
    statement_from: from, statement_to: to,
    statement_opening_balance: from ? '400.00' : '0.00',
    statement_closing_balance: '700.00',
    statement_current_balance: '720.00',
  }
}

function mount(initialEntries, initialIndex) {
  return render(
    <MemoryRouter initialEntries={initialEntries} initialIndex={initialIndex}>
      <Routes>
        <Route path="/customers" element={<h1>Customers list page</h1>} />
        <Route path="/reports/customer-sales" element={<h1>Customer sales report page</h1>} />
        <Route path="/customers/:id" element={<CustomerDetailPage />} />
      </Routes>
    </MemoryRouter>
  )
}

let reportSpy
beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
  vi.spyOn(customersApi, 'fetchCustomerMRPPricing').mockResolvedValue({ pricing: [], available_mrps: [] })
  reportSpy = vi.spyOn(customersApi, 'fetchCustomerReport').mockImplementation(async (_id, range = {}) => reportFor(range))
})
afterEach(() => {
  delete window.history.length
})

function fakeHistoryLength(n) {
  Object.defineProperty(window.history, 'length', { configurable: true, get: () => n })
}

describe('Customer ledger back control', () => {
  it('returns to the page the user came from (e.g. the Customer Sales report)', async () => {
    fakeHistoryLength(3)
    const user = userEvent.setup()
    mount(['/reports/customer-sales', '/customers/21'], 1)
    await screen.findByRole('heading', { name: 'Test Customer' })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByText('Customer sales report page')).toBeInTheDocument()
  })

  it('falls back to the customers list when there is no history', async () => {
    fakeHistoryLength(1)
    const user = userEvent.setup()
    mount(['/customers/21'], 0)
    await screen.findByRole('heading', { name: 'Test Customer' })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByText('Customers list page')).toBeInTheDocument()
  })

  it('falls back to the customers list when the ledger was opened directly', async () => {
    fakeHistoryLength(5) // other sites earlier in this tab
    const user = userEvent.setup()
    mount(['/customers/21'], 0)
    await screen.findByRole('heading', { name: 'Test Customer' })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByText('Customers list page')).toBeInTheDocument()
  })
})

describe('Customer ledger date filter', () => {
  it('defaults to the current financial year and shows the brought-forward balance', async () => {
    mount(['/customers/21'], 0)
    await screen.findByRole('heading', { name: 'Test Customer' })
    await waitFor(() => expect(reportSpy).toHaveBeenCalledWith('21', { from: startOfFinancialYear(), to: today() }))
    expect(screen.getByLabelText('Statement from date')).toHaveValue(startOfFinancialYear())
    expect(screen.getByLabelText('Statement to date')).toHaveValue(today())
    expect(await screen.findByText('Brought forward')).toBeInTheDocument()
    expect(screen.getByText('₹400.00')).toBeInTheDocument()
    expect(screen.getByText(new RegExp(`Balance as of ${today()}`))).toBeInTheDocument()
  })

  it('re-fetches the statement when the range changes', async () => {
    mount(['/customers/21'], 0)
    await screen.findByRole('heading', { name: 'Test Customer' })
    fireEvent.change(screen.getByLabelText('Statement from date'), { target: { value: '2026-10-01' } })
    await waitFor(() => expect(reportSpy).toHaveBeenLastCalledWith('21', { from: '2026-10-01', to: today() }))
    fireEvent.change(screen.getByLabelText('Statement to date'), { target: { value: '2026-10-31' } })
    await waitFor(() => expect(reportSpy).toHaveBeenLastCalledWith('21', { from: '2026-10-01', to: '2026-10-31' }))
  })
})
