import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import NewInvoicePage from '../pages/NewInvoicePage'
import * as customersApi from '../api/customers'
import api from '../api/client'

const useAuth = vi.hoisted(() => vi.fn(() => ({ user: { id: 1, username: 'admin', role: 'admin' }, token: 'tok', loading: false })))
vi.mock('../context/AuthContext', () => ({ useAuth }))

const SAMPLE_CUSTOMER = {
  id: 42,
  name: 'ABC Traders',
  customer_type: 'B2B',
  contact_info: '9820098200',
  gstin: '27AABCU9603R1ZM',
  state: 'Maharashtra',
  state_code: '27',
  is_active: true,
}

const SAMPLE_PRODUCT = {
  id: 101,
  name: "Chheda's Salt-n-Pepper Banana Chips",
  mrp: '10.00',
  current_stock: '500.000',
  base_unit: 'piece',
  tax_rate: '5.00',
  attributes: {
    units_per_master_box: 100,
    net_weight: 0.045,
  },
}

describe('NewInvoicePage Line Item Layout and Functionality', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      if (url === '/customers/') {
        return Promise.resolve({ data: { results: [SAMPLE_CUSTOMER] } })
      }
      if (url === `/customers/${SAMPLE_CUSTOMER.id}/report/`) {
        return Promise.resolve({ data: { outstanding_balance: '1500.00' } })
      }
      if (url === '/products/') {
        return Promise.resolve({ data: { results: [SAMPLE_PRODUCT] } })
      }
      return Promise.resolve({ data: {} })
    })

    vi.spyOn(customersApi, 'fetchCustomerMRPPricing').mockResolvedValue({
      pricing: [
        {
          mrp: '10.00',
          rate_per_piece: '8.10',
          is_active: true,
        },
      ],
    })
  })

  it('renders line item with visible MRP, auto-filled customer rate, editable rate, compact discount %, and line total', async () => {
    const user = userEvent.setup()

    render(
      <MemoryRouter>
        <NewInvoicePage />
      </MemoryRouter>
    )

    // Wait for customer list to load
    await waitFor(() => {
      expect(screen.getByText('Walk-in (no account)')).toBeInTheDocument()
    })

    // Search and select customer
    const customerSearch = screen.getByLabelText('Search customer')
    await user.type(customerSearch, 'ABC')
    await waitFor(() => {
      expect(screen.getByText('ABC Traders')).toBeInTheDocument()
    })
    await user.click(screen.getByText('ABC Traders'))

    // Search and add product
    const productSearch = screen.getByLabelText('Search products')
    await user.type(productSearch, 'Banana')
    await waitFor(() => {
      expect(screen.getByText("Chheda's Salt-n-Pepper Banana Chips")).toBeInTheDocument()
    })
    await user.click(screen.getByText("Chheda's Salt-n-Pepper Banana Chips"))

    // 1. Verify product name is in line item
    await waitFor(() => {
      expect(screen.getByText("Chheda's Salt-n-Pepper Banana Chips")).toBeInTheDocument()
    })

    // 2. Verify selected product MRP is rendered read-only
    const mrpInput = screen.getByLabelText(/MRP for Chheda's Salt-n-Pepper Banana Chips/i)
    expect(mrpInput).toBeInTheDocument()
    expect(mrpInput).toHaveValue('₹10.00')
    expect(mrpInput).toHaveAttribute('readonly')

    // 3. Verify Rate / Piece input is present with auto-filled customer rate ₹8.10
    const rateInput = screen.getByLabelText(/Selling rate per piece for Chheda's Salt-n-Pepper Banana Chips/i)
    expect(rateInput).toBeInTheDocument()
    expect(rateInput).toHaveValue(8.1)

    // 4. Verify compact customer rate indicator is present
    expect(screen.getByText(/✓ Customer MRP rate \(₹8.10\/pc\)/i)).toBeInTheDocument()

    // 5. Verify Discount input and ₹ indicator (discount_amount is rupees, not a percentage)
    const discInput = screen.getByLabelText(/Discount for Chheda's Salt-n-Pepper Banana Chips/i)
    expect(discInput).toBeInTheDocument()
    expect(discInput).toHaveValue(0)
    expect(screen.getByText('₹')).toBeInTheDocument()

    // 6. Verify GST slab and line total calculation (1 pc @ 8.10 with 5% GST = 8.10 * 1.05 = 8.505)
    expect(screen.getAllByText('5%').length).toBeGreaterThan(0)
    expect(screen.getAllByText('₹8.505').length).toBe(2) // in line item and grand total
  })

  it('allows manual rate override and updates calculations accordingly', async () => {
    const user = userEvent.setup()

    render(
      <MemoryRouter>
        <NewInvoicePage />
      </MemoryRouter>
    )

    // Add product directly (walk-in customer has no customer MRP pricing)
    const productSearch = screen.getByLabelText('Search products')
    await user.type(productSearch, 'Banana')
    await waitFor(() => {
      expect(screen.getByText("Chheda's Salt-n-Pepper Banana Chips")).toBeInTheDocument()
    })
    await user.click(screen.getByText("Chheda's Salt-n-Pepper Banana Chips"))

    // Verify rate input is empty for walk-in with no customer pricing
    const rateInput = screen.getByLabelText(/Selling rate per piece for Chheda's Salt-n-Pepper Banana Chips/i)
    expect(rateInput).toHaveValue(null)
    expect(screen.getByText(/No MRP rate configured/i)).toBeInTheDocument()

    // Manually enter rate 12.50
    await user.type(rateInput, '12.50')
    expect(rateInput).toHaveValue(12.5)
    expect(screen.getByText('(manual override)')).toBeInTheDocument()

    // Verify calculation: 1 pc @ 12.50 + 5% GST = 12.50 * 1.05 = 13.125
    expect(screen.getAllByText('₹13.125').length).toBe(2) // line total + grand total

    // Update quantity to 10
    const qtyInput = screen.getByLabelText(/Quantity for Chheda's Salt-n-Pepper Banana Chips/i)
    await user.clear(qtyInput)
    await user.type(qtyInput, '10')

    // 10 pcs @ 12.50 = 125.00 + 5% GST (6.25) = 131.25
    await waitFor(() => {
      expect(screen.getAllByText('₹131.25').length).toBe(2)
    })

    // Apply discount of 5.00
    const discInput = screen.getByLabelText(/Discount for Chheda's Salt-n-Pepper Banana Chips/i)
    await user.clear(discInput)
    await user.type(discInput, '5')

    // Net taxable: 125.00 - 5.00 = 120.00, GST 5% = 6.00, total = 126.00
    await waitFor(() => {
      expect(screen.getAllByText('₹126.00').length).toBe(2)
    })
  })

  describe('validation and header', () => {
    async function addBananaLine(user) {
      await user.type(screen.getByLabelText('Search products'), 'Banana')
      await user.click(await screen.findByText("Chheda's Salt-n-Pepper Banana Chips"))
      await screen.findByLabelText(/Quantity for Chheda's Salt-n-Pepper Banana Chips/i)
    }

    it('links back to the invoices list', async () => {
      render(<MemoryRouter><NewInvoicePage /></MemoryRouter>)
      const link = await screen.findByRole('link', { name: /Back to invoices/ })
      expect(link.getAttribute('href')).toBe('/invoices')
      expect(screen.queryByText(/Back to products/)).not.toBeInTheDocument()
    })

    it('shows an error and blocks submit when the place of supply is not a valid state code', async () => {
      const user = userEvent.setup()
      const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { id: 1 } })
      render(<MemoryRouter><NewInvoicePage /></MemoryRouter>)
      await screen.findByText('Walk-in (no account)')
      await addBananaLine(user)

      const place = screen.getByLabelText(/Place of supply/)
      await user.type(place, '99')
      await user.tab()
      expect(await screen.findByText('Enter a valid 2-digit state code')).toBeInTheDocument()
      expect(place).toHaveAttribute('aria-invalid', 'true')

      await user.click(screen.getByRole('button', { name: /Create invoice/ }))
      expect(post).not.toHaveBeenCalled()
    })

    it('warns, without blocking, when the place of supply differs from the customer GSTIN state', async () => {
      const user = userEvent.setup()
      render(<MemoryRouter><NewInvoicePage /></MemoryRouter>)
      await screen.findByText('Walk-in (no account)')
      await user.type(screen.getByLabelText('Search customer'), 'ABC')
      await user.click(await screen.findByText('ABC Traders'))
      const place = screen.getByLabelText(/Place of supply/)
      expect(place).toHaveValue('27')
      await user.clear(place)
      await user.type(place, '29')
      expect(await screen.findByText('GSTIN state code does not match the selected state')).toBeInTheDocument()
      expect(place).not.toHaveAttribute('aria-invalid', 'true')
    })

    it('rejects a zero quantity and focuses the quantity field', async () => {
      const user = userEvent.setup()
      const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { id: 1 } })
      render(<MemoryRouter><NewInvoicePage /></MemoryRouter>)
      await screen.findByText('Walk-in (no account)')
      await addBananaLine(user)

      const qty = screen.getByLabelText(/Quantity for Chheda's Salt-n-Pepper Banana Chips/i)
      await user.clear(qty)
      await user.type(qty, '0')
      await user.click(screen.getByRole('button', { name: /Create invoice/ }))

      expect(post).not.toHaveBeenCalled()
      expect(qty).toHaveAttribute('aria-invalid', 'true')
      expect(qty).toHaveFocus()
    })
  })
})
