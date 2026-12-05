import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MobileNewOrder from '../mobile/MobileNewOrder'
import MobileCustomerDetail from '../mobile/MobileCustomerDetail'
import MobileHome from '../mobile/MobileHome'
import MobileStock from '../mobile/MobileStock'
import * as customersApi from '../api/customers'
import * as inventoryApi from '../api/inventory'
import * as invoicesApi from '../api/invoices'
import * as reportsApi from '../api/reports'

const CHIPS = {
  id: 11, name: 'Banana Chips', mrp: '10.00', sku: 'BC-10', tax_rate: '5.00', current_stock: '120.000',
  low_stock_threshold: '20.000', base_unit: 'piece', is_active: true,
}
const MIXTURE = {
  id: 12, name: 'Mixture', mrp: '20.00', sku: 'MX-20', tax_rate: '12.00', current_stock: '4.000',
  low_stock_threshold: '10.000', base_unit: 'piece', is_active: true,
}

function renderRoute(path, routePath, element) {
  return render(<MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path={routePath} element={element} />
      <Route path="*" element={<h1>Elsewhere</h1>} />
    </Routes>
  </MemoryRouter>)
}

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('mobile New order', () => {
  beforeEach(() => {
    vi.spyOn(invoicesApi, 'fetchBillingSettings').mockResolvedValue({ round_off_invoice_total: false })
    vi.spyOn(inventoryApi, 'fetchProducts').mockImplementation(async ({ search }) => ({
      count: 1, next: null, results: [CHIPS, MIXTURE].filter((p) => p.name.toLowerCase().includes(String(search).toLowerCase())),
    }))
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue({ count: 0, results: [] })
    vi.spyOn(customersApi, 'fetchCustomerMRPPricing').mockResolvedValue({ pricing: [] })
  })

  it('searches, adds (tap again for +1), prices and posts an order with the shared payload', async () => {
    const user = userEvent.setup()
    const create = vi.spyOn(invoicesApi, 'createInvoice').mockResolvedValue({ id: 91, invoice_number: 'INV-0091', total_amount: '21.00' })
    renderRoute('/invoices/new', '/invoices/new', <MobileNewOrder />)

    const search = screen.getByRole('searchbox', { name: 'Search products' })
    await user.type(search, 'banana')
    await user.click(await screen.findByRole('button', { name: 'Add Banana Chips' }))
    expect(search).toHaveValue('')
    expect(screen.getByLabelText('Quantity of Banana Chips')).toHaveValue(1)

    await user.type(search, 'banana')
    await user.click(await screen.findByRole('button', { name: 'Add Banana Chips' }))
    expect(screen.getByLabelText('Quantity of Banana Chips')).toHaveValue(2)

    // No rate yet: posting is refused with a plain message.
    await user.click(screen.getByRole('button', { name: 'Post invoice' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a rate for Banana Chips.')
    expect(create).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('Rate per piece for Banana Chips'), '10')
    // 2 × ₹10 + 5% GST (exclusive) = ₹21.00
    expect(screen.getByTestId('order-total')).toHaveTextContent('₹21.00')

    await user.click(screen.getByRole('button', { name: 'Post invoice' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create).toHaveBeenCalledWith({
      customer: null,
      payment_type: 'cash',
      tax_mode: 'exclusive',
      place_of_supply: '',
      notes: '',
      line_items: [{ product: 11, quantity: 2, sales_unit_name: 'piece', conversion_factor: 1, rate_charged: 10, discount_amount: 0, tax_rate: 5 }],
    }, { draft: false })
    expect(await screen.findByRole('heading', { name: 'INV-0091' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Start next order' }))
    expect(screen.getByRole('searchbox', { name: 'Search products' })).toHaveValue('')
    expect(screen.queryByLabelText('Quantity of Banana Chips')).not.toBeInTheDocument()
  })

  it('applies the customer MRP rate and allows credit for an account customer', async () => {
    const user = userEvent.setup()
    vi.spyOn(customersApi, 'fetchCustomers').mockResolvedValue({ count: 1, results: [{ id: 5, name: 'Sharma Stores', state_code: '27', outstanding_balance: '0.00' }] })
    vi.spyOn(customersApi, 'fetchCustomerMRPPricing').mockResolvedValue({ pricing: [{ mrp: '10.00', rate_per_piece: '8.10', is_active: true }] })
    const create = vi.spyOn(invoicesApi, 'createInvoice').mockResolvedValue({ id: 92, invoice_number: 'INV-0092', total_amount: '8.51' })
    renderRoute('/invoices/new', '/invoices/new', <MobileNewOrder />)

    await user.type(screen.getByRole('searchbox', { name: 'Search products' }), 'banana')
    await user.click(await screen.findByRole('button', { name: 'Add Banana Chips' }))
    expect(screen.getByRole('button', { name: 'Credit' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Choose' }))
    const sheet = screen.getByRole('dialog', { name: 'Choose customer' })
    await user.click(await within(sheet).findByRole('button', { name: /Sharma Stores/ }))
    await waitFor(() => expect(screen.getByLabelText('Rate per piece for Banana Chips')).toHaveValue(8.1))
    expect(screen.getByText('Customer MRP rate', { exact: false })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Credit' }))
    await user.click(screen.getByRole('button', { name: 'Post invoice' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0]).toMatchObject({ customer: 5, payment_type: 'credit', place_of_supply: '27' })
  })
})

describe('mobile customer detail', () => {
  it('shows the outstanding balance and records a payment inline', async () => {
    const user = userEvent.setup()
    vi.spyOn(customersApi, 'fetchCustomer').mockResolvedValue({ id: 5, name: 'Sharma Stores', contact_info: '98200 00000' })
    const report = vi.spyOn(customersApi, 'fetchCustomerReport')
      .mockResolvedValueOnce({ customer_name: 'Sharma Stores', outstanding_balance: '1500.00', credit_limit: '0', invoices: [
        { id: 31, invoice_number: 'INV-0031', invoice_date: '2026-12-01', total_amount: '1500.00', state: 'POSTED', payment_status: 'credit' },
      ] })
      .mockResolvedValueOnce({ customer_name: 'Sharma Stores', outstanding_balance: '1000.00', credit_limit: '0', invoices: [] })
    const pay = vi.spyOn(customersApi, 'recordPayment').mockResolvedValue({ id: 1 })
    renderRoute('/customers/5', '/customers/:id', <MobileCustomerDetail />)

    expect(await screen.findByTestId('customer-outstanding')).toHaveTextContent('₹1,500.00')
    expect(screen.getByRole('link', { name: /INV-0031/ })).toHaveAttribute('href', '/invoices/31')

    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await user.type(screen.getByLabelText('Payment amount'), '500')
    await user.click(screen.getByRole('button', { name: 'UPI' }))
    await user.click(screen.getByRole('button', { name: 'Save payment' }))

    await waitFor(() => expect(pay).toHaveBeenCalledWith({ customer: 5, amount: '500', paymentMethod: 'upi', referenceNumber: '' }))
    await waitFor(() => expect(screen.getByTestId('customer-outstanding')).toHaveTextContent('₹1,000.00'))
    expect(report).toHaveBeenCalledTimes(2)
  })
})

describe('mobile stock', () => {
  it('lists sellable stock and filters to low stock across all pages', async () => {
    const user = userEvent.setup()
    const fetch = vi.spyOn(inventoryApi, 'fetchProducts').mockImplementation(async ({ page }) => (
      page === 1 ? { count: 2, next: 'page2', results: [CHIPS] } : { count: 2, next: null, results: [MIXTURE] }
    ))
    renderRoute('/inventory', '/inventory', <MobileStock />)

    expect(await screen.findByText('Banana Chips')).toBeInTheDocument()
    expect(screen.getByText('120 pcs')).toBeInTheDocument()
    expect(screen.queryByText('Mixture')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Low stock' }))
    expect(await screen.findByText('Mixture')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Banana Chips')).not.toBeInTheDocument())
    expect(screen.getByText('1 product at or below threshold')).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ page: 2, is_active: 'true' }))
  })
})

describe('mobile home', () => {
  it("shows today's sales, outstanding dues and the low-stock count", async () => {
    vi.spyOn(reportsApi, 'fetchDashboard').mockResolvedValue({
      today: { net_sales: '4520.50', invoice_count: 7 },
      customer_outstanding_total: '18250.00',
      active_customers: 42,
      low_stock: [{ id: 12, name: 'Mixture', current_stock: '4.000', low_stock_threshold: '10.000' }],
      recent_sales: [],
    })
    renderRoute('/dashboard', '/dashboard', <MobileHome />)
    expect(await screen.findByTestId('today-sales')).toHaveTextContent('₹4,520.50')
    expect(screen.getByTestId('outstanding-dues')).toHaveTextContent('₹18,250.00')
    expect(screen.getByTestId('low-stock-count')).toHaveTextContent('1')
    expect(screen.getByRole('link', { name: 'New order' })).toHaveAttribute('href', '/invoices/new')
    expect(screen.getByRole('link', { name: 'Record payment' })).toHaveAttribute('href', '/customers?pay=1')
  })

  it("falls back to the staff sales summary when the dashboard is admin-only", async () => {
    vi.spyOn(reportsApi, 'fetchDashboard').mockRejectedValue({ response: { status: 403 } })
    vi.spyOn(reportsApi, 'fetchSalesReport').mockResolvedValue({ net_sales: '900.00', invoice_count: 2 })
    renderRoute('/dashboard', '/dashboard', <MobileHome />)
    await waitFor(() => expect(screen.getByTestId('today-sales')).toHaveTextContent('₹900.00'))
    expect(screen.queryByTestId('outstanding-dues')).not.toBeInTheDocument()
  })
})
