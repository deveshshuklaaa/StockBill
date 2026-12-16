// Regression tests for the customers + customer financial account UI.
//
// Covers: /customers list (server-side search wiring, active filter,
// authoritative outstanding from backend, pagination, empty/error states)
// and /customers/:id detail (identity/GST/credit info, invoice history
// links to the existing /invoices/:id route, payment history, backend-
// computed statement rows rendered verbatim, record-payment flow,
// reversal visibility by role) against the real API contract.
//
// The UI must never compute outstanding/available credit itself: these
// tests assert the exact backend values flow through unchanged.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CustomersPage from '../pages/CustomersPage'
import CustomerDetailPage from '../pages/CustomerDetailPage'
import * as customersApi from '../api/customers'
import * as client from '../api/client'
import { ToastProvider } from '../components/Toast'
import { ConfirmProvider } from '../hooks/useConfirm'

const useAuth = vi.hoisted(() => vi.fn(() => ({ user: { id: 1, username: 'tester', role: 'admin' }, token: 'tok', loading: false })))
vi.mock('../context/AuthContext', () => ({ useAuth }))

const LIST_PAGE_1 = {
  count: 2,
  next: null,
  previous: null,
  results: [
    {
      id: 21,
      name: 'J K Traders',
      contact_info: '9820011122',
      gstin: '27JKTRADERS1A1Z5',
      state: 'Maharashtra',
      state_code: '27',
      customer_type: 'B2B',
      is_regular: true,
      is_active: true,
      credit_limit: '5000.00',
      outstanding_balance: '1102.00',
      available_credit: '3898.00',
    },
    {
      id: 22,
      name: 'Archived Store',
      contact_info: '',
      gstin: '',
      state: '',
      state_code: '',
      customer_type: 'B2C',
      is_regular: false,
      is_active: false,
      credit_limit: '0.00',
      outstanding_balance: '0.00',
      available_credit: '0.00',
    },
  ],
}

const DETAIL = {
  id: 21,
  name: 'J K Traders',
  contact_info: '9820011122',
  billing_address: 'Shop 2, Market',
  shipping_address: 'Shop 2, Market',
  state: 'Maharashtra',
  state_code: '27',
  pincode: '400001',
  customer_type: 'B2B',
  gst_registration_type: 'registered',
  gstin: '27JKTRADERS1A1Z5',
  credit_limit: '5000.00',
  credit_days: 15,
  opening_balance: '0.00',
  is_regular: true,
  is_active: true,
  outstanding_balance: '952.00',
  available_credit: '4048.00',
}

const REPORT = {
  customer_id: 21,
  customer_name: 'J K Traders',
  is_active: true,
  credit_limit: '5000.00',
  outstanding_balance: '952.00',
  available_credit: '4048.00',
  invoices: [
    {
      id: 11,
      invoice_number: 'INV-20260912-1',
      invoice_date: '2026-09-12',
      payment_status: 'partially_paid',
      total_amount: '1102.00',
      state: 'POSTED',
      payment_type: 'credit',
    },
  ],
  payments: [
    {
      id: 31,
      invoice_id: 11,
      invoice_number: 'INV-20260912-1',
      amount: '150.00',
      reversed_amount: '0.00',
      payment_date: '2026-09-13',
      notes: '',
    },
  ],
  statement: [
    { date: '2026-09-12', reference: 'INV-20260912-1', type: 'INVOICE', debit: '1102.00', credit: null, balance: '1102.00' },
    { date: '2026-09-13', reference: 'INV-20260912-1', type: 'PAYMENT', debit: null, credit: '150.00', balance: '952.00' },
    { date: '2026-09-13', reference: 'Reversal of payment #31', type: 'PAYMENT_REVERSAL', debit: '0.00', credit: null, balance: '952.00' },
  ],
  statement_closing_balance: '952.00',
}

let lastListParams = null
let mockUser = { id: 1, username: 'tester', role: 'admin' }

function mountPage(ui, { role = 'admin', route = '/customers' } = {}) {
  mockUser = role ? { id: 1, username: 'tester', role } : null
  useAuth.mockImplementation(() => ({ user: mockUser, token: 'tok', loading: false }))
  return render(
    <ToastProvider>
      <ConfirmProvider>
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/customers" element={ui === 'list' ? <CustomersPage /> : undefined} />
            <Route path="/customers/:id" element={ui === 'detail' ? <CustomerDetailPage /> : undefined} />
          </Routes>
        </MemoryRouter>
      </ConfirmProvider>
    </ToastProvider>
  )
}

beforeEach(() => {
  lastListParams = null
  mockUser = { id: 1, username: 'tester', role: 'admin' }
  useAuth.mockImplementation(() => ({ user: mockUser, token: 'tok', loading: false }))
  vi.restoreAllMocks()
})

describe('CustomersPage', () => {
  it('lists customers with authoritative outstanding and credit limit', async () => {
    vi.spyOn(customersApi, 'fetchCustomers').mockImplementation(async (params = {}) => {
      lastListParams = params
      return LIST_PAGE_1
    })

    mountPage('list')

    await screen.findByText('J K Traders')
    expect(screen.getByText('₹5,000.00')).toBeInTheDocument()
    expect(screen.getByText('₹1,102.00')).toBeInTheDocument()
    expect(screen.getAllByText('Archived').length).toBeGreaterThan(0)
    expect(lastListParams.page).toBe(1)

    const detailLink = screen.getAllByRole('link', { name: /J K Traders/ })[0]
    expect(detailLink.getAttribute('href')).toBe('/customers/21')
  })

  it('sends server-side search and status filters', async () => {
    const user = userEvent.setup()
    let capturedParams = null
    vi.spyOn(customersApi, 'fetchCustomers').mockImplementation(async (params = {}) => {
      capturedParams = params
      return LIST_PAGE_1
    })

    mountPage('list')
    await screen.findByText('J K Traders')

    await user.type(screen.getByLabelText('Search customers'), 'J K')
    await waitFor(() => {
      expect(capturedParams.search).toBe('J K')
      expect(capturedParams.page).toBe(1)
    })

    await user.selectOptions(screen.getByLabelText('Filter by status'), 'false')
    await waitFor(() => {
      expect(capturedParams.isActive).toBe('false')
    })
  })

  it('shows both export buttons to admins and sends the current filters', async () => {
    const user = userEvent.setup()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)
    const detailsSpy = vi.spyOn(customersApi, 'exportCustomersXlsx').mockResolvedValue('stockbill-customers.xlsx')
    const outstandingSpy = vi.spyOn(customersApi, 'exportCustomerOutstandingXlsx').mockResolvedValue('stockbill-customer-outstanding.xlsx')

    mountPage('list')
    await screen.findByText('J K Traders')
    await user.selectOptions(screen.getByLabelText('Filter by status'), 'true')
    await user.type(screen.getByLabelText('Search customers'), 'J K')
    await waitFor(() => expect(customersApi.fetchCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'J K', isActive: 'true' })))

    await user.click(screen.getByRole('button', { name: 'Export customer details to Excel' }))
    expect(detailsSpy).toHaveBeenCalledWith({ search: 'J K', isActive: 'true' })
    await user.click(screen.getByRole('button', { name: 'Export outstanding amounts to Excel' }))
    expect(outstandingSpy).toHaveBeenCalledWith({ search: 'J K', isActive: 'true' })
  })

  it('hides both export buttons from staff', async () => {
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)
    const detailsSpy = vi.spyOn(customersApi, 'exportCustomersXlsx')

    mountPage('list', { role: 'staff' })
    await screen.findByText('J K Traders')
    expect(screen.queryByRole('button', { name: 'Export customer details to Excel' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Export outstanding amounts to Excel' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Export/ })).not.toBeInTheDocument()
    expect(detailsSpy).not.toHaveBeenCalled()
  })

  it('shows the empty state when no customers match', async () => {
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue({
      count: 0, next: null, previous: null, results: [],
    })
    mountPage('list')
    await screen.findByText('No customers yet.')
  })

  it('surfaces API errors without raw coercion', async () => {
    vi.spyOn(customersApi, 'fetchCustomers').mockRejectedValue({
      response: { status: 403, data: { detail: 'Only admin users can access this endpoint.' } },
    })
    vi.spyOn(client, 'apiErrorMessage').mockImplementation((err) => err.response.data.detail)

    mountPage('list', { role: 'staff' })
    await screen.findByText('Only admin users can access this endpoint.')
    expect(document.body.textContent).not.toMatch(/0:/)
  })

  it('displays Add Customer form at the top, focuses Customer name, and prevents duplicate rendering', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)

    const user = userEvent.setup()
    mountPage('list')
    await screen.findByText('J K Traders')

    // Click Add Customer
    const addBtn = screen.getByRole('button', { name: 'Add customer' })
    await user.click(addBtn)

    // Form should appear
    const formHeading = await screen.findByRole('heading', { name: 'Add customer', level: 2 })
    expect(formHeading).toBeInTheDocument()

    // Positioned above table-frame
    const formContainer = document.querySelector('.customer-form-container')
    const tableFrame = document.querySelector('.table-frame')
    expect(formContainer).toBeInTheDocument()
    expect(tableFrame).toBeInTheDocument()
    expect(formContainer.compareDocumentPosition(tableFrame) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Form is rendered only once
    const forms = document.querySelectorAll('form.record-form')
    expect(forms.length).toBe(1)

    // scrollIntoView called
    expect(window.HTMLElement.prototype.scrollIntoView).toHaveBeenCalled()

    // First input (Customer name) focused
    const nameInput = screen.getByLabelText(/Customer name/i)
    await waitFor(() => {
      expect(document.activeElement).toBe(nameInput)
    })
  })

  it('preserves entered values and refocuses Customer name if Add customer is clicked again while already open', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)

    const user = userEvent.setup()
    mountPage('list')
    await screen.findByText('J K Traders')

    const addBtn = screen.getByRole('button', { name: 'Add customer' })
    await user.click(addBtn)

    const nameInput = screen.getByLabelText(/Customer name/i)
    await user.type(nameInput, 'Unsaved Customer Name')
    const phoneInput = screen.getByLabelText(/Phone/i)
    await user.type(phoneInput, '9998887776')

    expect(nameInput.value).toBe('Unsaved Customer Name')
    expect(phoneInput.value).toBe('9998887776')

    // Click Add customer again
    await user.click(addBtn)

    // Values remain intact
    expect(screen.getByLabelText(/Customer name/i).value).toBe('Unsaved Customer Name')
    expect(screen.getByLabelText(/Phone/i).value).toBe('9998887776')
    expect(window.HTMLElement.prototype.scrollIntoView).toHaveBeenCalled()
    expect(document.activeElement).toBe(nameInput)
  })

  it('cancels form and resets entered data on Cancel', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)

    const user = userEvent.setup()
    mountPage('list')
    await screen.findByText('J K Traders')

    const addBtn = screen.getByRole('button', { name: 'Add customer' })
    await user.click(addBtn)

    const nameInput = screen.getByLabelText(/Customer name/i)
    await user.type(nameInput, 'Temporary Customer')

    // Click Cancel
    const cancelBtn = screen.getByRole('button', { name: 'Cancel' })
    await user.click(cancelBtn)

    // Form disappears
    expect(screen.queryByRole('heading', { name: 'Add customer', level: 2 })).not.toBeInTheDocument()

    // Re-opening should now show an empty form
    await user.click(addBtn)
    expect(screen.getByLabelText(/Customer name/i).value).toBe('')
  })

  it('saves new customer via API, closes form, and refreshes the list', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)
    const postSpy = vi.spyOn(client.default, 'post').mockResolvedValue({
      data: { id: 25, name: 'Fresh Customer Pvt Ltd' },
    })

    const user = userEvent.setup()
    mountPage('list')
    await screen.findByText('J K Traders')

    await user.click(screen.getByRole('button', { name: 'Add customer' }))

    await user.type(screen.getByLabelText(/Customer name/i), 'Fresh Customer Pvt Ltd')
    await user.type(screen.getByLabelText(/Phone/i), '9876543210')

    await user.click(screen.getByRole('button', { name: 'Save customer' }))

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/customers/',
        expect.objectContaining({
          name: 'Fresh Customer Pvt Ltd',
          contact_info: '9876543210',
        })
      )
    })

    // Form closed after save
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Add customer', level: 2 })).not.toBeInTheDocument()
    })
  })

  it('blocks saving a customer with an invalid GSTIN and shows the reason under the field', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)
    const postSpy = vi.spyOn(client.default, 'post').mockResolvedValue({ data: { id: 26 } })

    const user = userEvent.setup()
    mountPage('list')
    await screen.findByText('J K Traders')
    await user.click(screen.getByRole('button', { name: 'Add customer' }))

    await user.type(screen.getByLabelText(/Customer name/i), 'Bad GSTIN Traders')
    await user.type(screen.getByLabelText(/GSTIN/i), '27AAAAA1111A1Z1')
    await user.click(screen.getByRole('button', { name: 'Save customer' }))

    expect(await screen.findByText('GSTIN check digit is wrong')).toBeInTheDocument()
    expect(screen.getByLabelText(/GSTIN/i)).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText(/GSTIN/i)).toHaveFocus()
    expect(postSpy).not.toHaveBeenCalled()
    // The form stays open with what was typed.
    expect(screen.getByLabelText(/Customer name/i).value).toBe('Bad GSTIN Traders')
  })

  it('validates phone, pincode and credit fields on blur', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)
    const user = userEvent.setup()
    mountPage('list')
    await screen.findByText('J K Traders')
    await user.click(screen.getByRole('button', { name: 'Add customer' }))

    await user.type(screen.getByLabelText(/Phone/i), '12345')
    await user.tab()
    expect(await screen.findByText('Enter a 10-digit mobile or a landline with STD code')).toBeInTheDocument()
    await user.type(screen.getByLabelText(/Pincode/i), '0123')
    await user.tab()
    expect(await screen.findByText('Pincode must be 6 digits')).toBeInTheDocument()
  })

  it('marks required fields and shows example placeholders', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)
    const user = userEvent.setup()
    mountPage('list')
    await screen.findByText('J K Traders')
    await user.click(screen.getByRole('button', { name: 'Add customer' }))

    expect(screen.getByLabelText(/Customer name/i)).toBeRequired()
    expect(screen.getByPlaceholderText('27AAPFU0939F1ZV')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('9876543210')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('411001')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('50000')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('30')).toBeInTheDocument()
  })

  it('asks for confirmation before archiving and only then calls the API', async () => {
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)
    const deleteSpy = vi.spyOn(client.default, 'delete').mockResolvedValue({})
    const confirmSpy = vi.spyOn(window, 'confirm')

    const user = userEvent.setup()
    mountPage('list')
    await screen.findByText('J K Traders')

    // Cancel: nothing is archived.
    await user.click(screen.getByRole('button', { name: /Archive/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Archive J K Traders?')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(deleteSpy).not.toHaveBeenCalled()

    // Confirm: the customer is archived and the list reloads.
    await user.click(screen.getByRole('button', { name: /Archive/ }))
    await screen.findByRole('alertdialog')
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Archive' }))
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('/customers/21/'))
    expect(await screen.findByText('J K Traders archived.')).toBeInTheDocument()
    expect(customersApi.fetchCustomers.mock.calls.length).toBeGreaterThan(1)
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('paginates the list and requests the next page', async () => {
    const user = userEvent.setup()
    const many = { count: 60, next: 'x', previous: null, results: LIST_PAGE_1.results }
    const fetchSpy = vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(many)
    mountPage('list')
    await screen.findByText('J K Traders')
    expect(screen.getByText('Showing 1–25 of 60')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(fetchSpy).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })))
  })

  it('maps a server 400 onto the matching field', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue(LIST_PAGE_1)
    vi.spyOn(client.default, 'post').mockRejectedValue({
      isAxiosError: true,
      response: { status: 400, data: { name: ['A customer with this name already exists.'] } },
    })
    const user = userEvent.setup()
    mountPage('list')
    await screen.findByText('J K Traders')
    await user.click(screen.getByRole('button', { name: 'Add customer' }))
    await user.type(screen.getByLabelText(/Customer name/i), 'J K Traders')
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    const messages = await screen.findAllByText('A customer with this name already exists.')
    expect(messages.length).toBeGreaterThan(0)
    expect(screen.getByLabelText(/Customer name/i)).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('CustomerDetailPage', () => {
  it('renders identity, GST, credit, invoice history links, and the backend statement verbatim', async () => {
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(REPORT)

    mountPage('detail', { route: '/customers/21' })

    await screen.findByText('J K Traders')
    expect(screen.getByText('27JKTRADERS1A1Z5')).toBeInTheDocument()
    expect(screen.getByText('Shop 2, Market')).toBeInTheDocument()
    expect(screen.getByText('Maharashtra (27) · 400001')).toBeInTheDocument()
    // Outstanding/balances appear in the credit summary and statement
    // closing rows; assert the authoritative value is present.
    expect(screen.getAllByText('₹952.00').length).toBeGreaterThan(0)
    expect(screen.getByText(/Limit ₹5,000\.00/)).toBeInTheDocument()
    expect(screen.getByText(/Available ₹4,048\.00/)).toBeInTheDocument()

    // Invoice history reuses the existing invoice detail route.
    const invoiceLink = screen.getByRole('link', { name: 'View' })
    expect(invoiceLink.getAttribute('href')).toBe('/invoices/11')

    // Statement rows are the backend's exact values, never recomputed.
    expect(screen.getAllByText('₹1,102.00').length).toBeGreaterThan(0)
    expect(screen.getByText('Payment Reversal')).toBeInTheDocument()
    expect(screen.getAllByText('INV-20260912-1').length).toBeGreaterThan(0)

    const view = screen.getAllByText('J K Traders')
    expect(view.length).toBeGreaterThan(0)
  })

  it('records a payment through the backend API and refreshes the report', async () => {
    const user = userEvent.setup()
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    const reportSpy = vi.spyOn(customersApi, 'fetchCustomerReport')
      .mockResolvedValue(REPORT)
    const recordSpy = vi.spyOn(customersApi, 'recordPayment').mockResolvedValue({
      id: 32, amount: '500.00', payment_method: 'cash',
    })

    mountPage('detail', { route: '/customers/21' })
    await screen.findByText('J K Traders')

    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await user.type(screen.getByPlaceholderText('e.g. 5000'), '500')
    await user.click(screen.getByRole('button', { name: 'Save payment' }))

    await waitFor(() => {
      expect(recordSpy).toHaveBeenCalledWith({
        customer: 21,
        invoice: null,
        amount: '500',
        paymentMethod: 'cash',
        referenceNumber: '',
        notes: '',
      })
    })
    // Report is re-fetched so outstanding comes from the backend again.
    await waitFor(() => {
      expect(reportSpy.mock.calls.length).toBeGreaterThan(1)
    })
  })

  it('requires a positive amount before calling the API', async () => {
    const user = userEvent.setup()
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(REPORT)
    const recordSpy = vi.spyOn(customersApi, 'recordPayment')

    mountPage('detail', { route: '/customers/21' })
    await screen.findByText('J K Traders')

    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await user.click(screen.getByRole('button', { name: 'Save payment' }))

    await waitFor(() => {
      expect(screen.getByText('Enter a payment amount greater than zero.')).toBeInTheDocument()
    })
    expect(recordSpy).not.toHaveBeenCalled()
  })

  it('exposes payment reversal for admins only, with reason and amount', async () => {
    const user = userEvent.setup()
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(REPORT)
    const reverseSpy = vi.spyOn(customersApi, 'reversePayment').mockResolvedValue({ id: 9 })

    mountPage('detail', { route: '/customers/21' })
    await screen.findByText('J K Traders')

    await user.click(screen.getByRole('button', { name: 'Reverse' }))
    // Opens as a modal dialog with focus on its first field.
    const dialog = screen.getByRole('dialog', { name: /Reverse payment #31/ })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByLabelText('Reversal amount')).toHaveFocus()
    await user.type(screen.getByLabelText('Reversal reason'), 'Entered twice')
    await user.type(screen.getByLabelText('Reversal amount'), '50')
    await user.click(screen.getByRole('button', { name: 'Reverse payment' }))

    await waitFor(() => {
      expect(reverseSpy).toHaveBeenCalledWith(31, '50', 'Entered twice')
    })
  })

  it('hides the reversal action from staff', async () => {
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(REPORT)

    mountPage('detail', { role: 'staff', route: '/customers/21' })
    await screen.findByText('J K Traders')
    expect(screen.queryByText('Reverse')).not.toBeInTheDocument()
  })

  it('shows the empty states when there is no history', async () => {
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue({
      ...REPORT,
      invoices: [],
      payments: [],
      statement: [],
      statement_closing_balance: '0.00',
    })

    mountPage('detail', { route: '/customers/21' })
    await screen.findByText('J K Traders')
    expect(screen.getByText('No invoices for this customer yet.')).toBeInTheDocument()
    expect(screen.getByText('No payments recorded for this customer yet.')).toBeInTheDocument()
    expect(screen.getByText('No transactions yet.')).toBeInTheDocument()
  })
})

describe('CustomerDetailPage reversal dialog', () => {
  it('Esc closes the reversal dialog without reversing', async () => {
    const user = userEvent.setup()
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(REPORT)
    const reverseSpy = vi.spyOn(customersApi, 'reversePayment').mockResolvedValue({ id: 9 })
    mountPage('detail', { route: '/customers/21' })
    await screen.findByText('J K Traders')
    await user.click(screen.getByRole('button', { name: 'Reverse' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(reverseSpy).not.toHaveBeenCalled()
  })
})

describe('CustomerDetailPage statement of account', () => {
  const STATEMENT_REPORT = {
    ...REPORT,
    business: { business_name: 'Divya Enterprises', gstin: '27DIVYA1234A1Z5', registered_address: 'Shop 1', phone: '' },
    statement_from: '2026-04-01',
    statement_to: '2026-12-16',
    statement_opening_balance: '0.00',
    statement_current_balance: '952.00',
  }

  it('defaults the statement period to the current financial year', async () => {
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    const reportSpy = vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(STATEMENT_REPORT)
    mountPage('detail', { route: '/customers/21' })
    await screen.findByText('J K Traders')
    const { from } = reportSpy.mock.calls.at(-1)[1]
    expect(from).toMatch(/^\d{4}-04-01$/)
  })

  it('prints a statement document whose closing balance matches the dues', async () => {
    const user = userEvent.setup()
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(STATEMENT_REPORT)
    let printed = null
    vi.spyOn(window, 'print').mockImplementation(() => { printed = document.querySelector('[data-testid="customer-statement-print"]')?.cloneNode(true) })
    mountPage('detail', { route: '/customers/21' })
    await screen.findByText('J K Traders')

    await user.click(screen.getByRole('button', { name: 'Print statement' }))
    expect(window.print).toHaveBeenCalledTimes(1)
    expect(printed).not.toBeNull()
    expect(printed.textContent).toContain('Divya Enterprises')
    expect(printed.textContent).toContain('Statement of account')
    expect(printed.querySelector('[data-testid="statement-closing"]').textContent).toBe('952.00 Due')
    // Unmounted again once printing is done, so Ctrl+P is not hijacked.
    expect(screen.queryByTestId('customer-statement-print')).not.toBeInTheDocument()
  })

  it('exports the statement for the selected period', async () => {
    const user = userEvent.setup()
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue(DETAIL)
    vi.spyOn(customersApi, 'fetchCustomerReport').mockResolvedValue(STATEMENT_REPORT)
    const exportSpy = vi.spyOn(customersApi, 'exportCustomerStatement').mockResolvedValue(undefined)
    mountPage('detail', { route: '/customers/21' })
    await screen.findByText('J K Traders')
    await user.click(screen.getByRole('button', { name: 'Export (Excel)' }))
    await waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(1))
    const [customerId, range] = exportSpy.mock.calls[0]
    expect(String(customerId)).toBe('21')
    expect(range.from).toMatch(/^\d{4}-04-01$/)
    expect(range.to).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
