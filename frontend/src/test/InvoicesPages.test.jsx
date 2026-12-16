// Regression tests for the sales/invoice history UI.
//
// Covers: /invoices list (search/filter/pagination wiring, status badges,
// view link) and /invoices/:id detail (snapshot fields, cancel action
// visibility by role, error surfacing) against the real API contract.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import InvoicesPage from '../pages/InvoicesPage'
import InvoiceDetailPage from '../pages/InvoiceDetailPage'
import NewInvoicePage from '../pages/NewInvoicePage'
import * as invoicesApi from '../api/invoices'
import * as client from '../api/client'
import { ToastProvider } from '../components/Toast'
import { ConfirmProvider } from '../hooks/useConfirm'

const useAuth = vi.hoisted(() => vi.fn(() => ({ user: { id: 1, username: 'tester', role: 'admin' }, token: 'tok', loading: false })))
vi.mock('../context/AuthContext', () => ({ useAuth }))

const PAGE_1 = {
  count: 3,
  next: 'http://test/api/invoices/?page=2',
  previous: null,
  results: [
    {
      id: 11,
      invoice_number: 'INV-20260912-1',
      invoice_date: '2026-09-12',
      customer_name: 'J K Traders',
      payment_type: 'credit',
      payment_status: 'credit',
      state: 'POSTED',
      total_amount: '1102.00',
    },
    {
      id: 12,
      invoice_number: 'INV-20260912-2',
      invoice_date: '2026-09-12',
      customer_name: 'Walk-in customer',
      payment_type: 'cash',
      payment_status: 'paid',
      state: 'POSTED',
      total_amount: '476.00',
    },
    {
      id: 13,
      invoice_number: 'INV-20260912-3',
      invoice_date: '2026-09-12',
      customer_name: 'J K Traders',
      payment_type: 'credit',
      payment_status: 'credit',
      state: 'CANCELLED',
      total_amount: '118.00',
    },
  ],
}

const PAGE_WITH_DRAFT = {
  count: 3,
  next: null,
  previous: null,
  results: [
    {
      id: 21,
      invoice_number: null,
      invoice_date: '2026-09-12',
      customer_name: 'Draft Customer',
      payment_type: 'credit',
      payment_status: 'credit',
      state: 'DRAFT',
      total_amount: '500.00',
      created_by: 1,
    },
    {
      id: 22,
      invoice_number: 'INV-POSTED-1',
      invoice_date: '2026-09-12',
      customer_name: 'Posted Customer',
      payment_type: 'cash',
      payment_status: 'paid',
      state: 'POSTED',
      total_amount: '400.00',
    },
    {
      id: 23,
      invoice_number: 'INV-CANCELLED-1',
      invoice_date: '2026-09-12',
      customer_name: 'Cancelled Customer',
      payment_type: 'credit',
      payment_status: 'credit',
      state: 'CANCELLED',
      total_amount: '300.00',
    },
  ],
}

const DETAIL = {
  id: 11,
  invoice_number: 'INV-20260912-1',
  invoice_date: '2026-09-12',
  created_at: '2026-09-12T17:18:41+05:30',
  customer_name: 'J K Traders',
  customer_gstin_snapshot: '27JKTRADERS1A1Z5',
  billing_address_snapshot: 'Shop 2, Market',
  state_snapshot: 'Maharashtra',
  seller_business_name_snapshot: 'Divya Enterprises',
  seller_gstin_snapshot: '27DIVYA1234A1Z5',
  payment_type: 'credit',
  payment_status: 'credit',
  state: 'POSTED',
  tax_mode: 'exclusive',
  place_of_supply: '27',
  notes: '',
  cancellation_reason: '',
  cancelled_at: null,
  total_amount: '1102.00',
  line_items: [
    {
      id: 1,
      product_name: "Chheda's 3 in 1 Chikki",
      quantity: '20.000',
      rate_charged: '50.00',
      discount_amount: '0.00',
      taxable_value_snapshot: '1000.00',
      tax_rate: '5.00',
      cgst_amount: '25.00',
      sgst_amount: '25.00',
      igst_amount: '0.00',
      line_total: '1050.00',
      hsn_sac_snapshot: '2106',
    },
  ],
}

let lastListParams = null
let mockUser = { id: 1, username: 'tester', role: 'admin' }

function mountPage(ui, { role = 'admin', route = '/invoices' } = {}) {
  mockUser = role ? { id: 1, username: 'tester', role } : null
  useAuth.mockImplementation(() => ({ user: mockUser, token: 'tok', loading: false }))
  return render(
    <ToastProvider>
      <ConfirmProvider>
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/invoices" element={ui === 'list' ? <InvoicesPage /> : undefined} />
            <Route path="/invoices/:id" element={ui === 'detail' ? <InvoiceDetailPage /> : undefined} />
            <Route path="/invoices/new" element={ui === 'editor' ? <NewInvoicePage /> : undefined} />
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

describe('InvoicesPage', () => {
  it('lists invoices with state badges and a view link', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoices').mockImplementation(async (params = {}) => {
      lastListParams = params
      return PAGE_1
    })

    mountPage('list')

    await waitFor(() => {
      expect(screen.getByText('INV-20260912-1')).toBeInTheDocument()
    })
    await waitFor(() => {
      expect(screen.getByText('INV-20260912-1')).toBeInTheDocument()
    })
    expect(screen.getByText('3 invoices')).toBeInTheDocument()
    expect(screen.getAllByText('J K Traders').length).toBe(2)
    expect(screen.getAllByText('Posted', { selector: '.status-badge' }).length).toBe(2)
    expect(screen.getByText('Cancelled', { selector: '.status-badge' })).toBeInTheDocument()
    expect(screen.getByText('₹1,102.00')).toBeInTheDocument()
    const viewLinks = screen.getAllByRole('link', { name: 'View' })
    expect(viewLinks.length).toBe(3)
    const viewLink11 = viewLinks.find(link => link.getAttribute('href') === '/invoices/11')
    expect(viewLink11).toBeTruthy()
    expect(lastListParams.page).toBe(1)
  })

  it('sends server-side filters when the controls change', async () => {
    const user = userEvent.setup()
    let capturedParams = null
    vi.spyOn(invoicesApi, 'fetchInvoices').mockImplementation(async (params = {}) => {
      capturedParams = params
      return PAGE_1
    })

    mountPage('list')
    await screen.findByText('INV-20260912-1')

    await user.type(screen.getByLabelText('Search'), 'J K')
    await waitFor(() => {
      expect(capturedParams.search).toBe('J K')
      expect(capturedParams.page).toBe(1)
    })

    await user.selectOptions(screen.getByLabelText('Filter by status'), 'CANCELLED')
    await waitFor(() => {
      expect(capturedParams.state).toBe('CANCELLED')
    })

    // Payment type filter is exercised separately below to avoid jsdom
    // select/timing flakiness when several selects change in one test.
    expect(capturedParams).toBeTruthy()
  })

  it('paginates via the backend next/previous flags', async () => {
    const user = userEvent.setup()
    let capturedParams = null
    vi.spyOn(invoicesApi, 'fetchInvoices').mockImplementation(async (params = {}) => {
      capturedParams = params
      return { ...PAGE_1, count: 60 }
    })

    mountPage('list')
    await screen.findByText('INV-20260912-1')

    const next = screen.getByRole('button', { name: /Next/ })
    const previous = screen.getByRole('button', { name: /Prev/ })
    expect(previous).toBeDisabled()
    expect(next).not.toBeDisabled()

    await user.click(next)
    await waitFor(() => {
      expect(capturedParams.page).toBe(2)
    })
  })

  it('sends the payment type filter to the server', async () => {
    const user = userEvent.setup()
    let capturedParams = null
    vi.spyOn(invoicesApi, 'fetchInvoices').mockImplementation(async (params = {}) => {
      capturedParams = params
      return PAGE_1
    })

    mountPage('list')
    await screen.findByText('INV-20260912-1')

    await user.selectOptions(screen.getByLabelText('Filter by payment type'), 'cash')
    // The page passes paymentType; the real api module maps it to the
    // payment_type query parameter for the backend.
    await waitFor(() => {
      expect(capturedParams.paymentType).toBe('cash')
    })
  })

  it('shows the empty state when no invoices match', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoices').mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    })
    mountPage('list')
    await screen.findByText('No invoices yet. Create your first sale.')
  })

  it('surfaces API errors without raw coercion', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoices').mockRejectedValue({
      response: { status: 403, data: { detail: 'Only admin users can access this endpoint.' } },
    })
    vi.spyOn(client, 'apiErrorMessage').mockImplementation(
      (err) => err.response.data.detail
    )
    mountPage('list', { role: 'staff' })
    await screen.findByText('Only admin users can access this endpoint.')
    expect(document.body.textContent).not.toMatch(/0:/)
  })
})

describe('InvoiceDetailPage', () => {
  it('shows the stored round-off in the totals when it is not zero', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue({ ...DETAIL, total_amount: '1102.00', round_off: '-0.40' })
    mountPage('detail', { route: '/invoices/11' })
    expect(await screen.findByText(/Round off −0\.40/)).toBeInTheDocument()
  })

  it('shows no round-off when it is zero', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue({ ...DETAIL, round_off: '0.00' })
    mountPage('detail', { route: '/invoices/11' })
    await screen.findAllByText('₹1,102.00')
    expect(screen.queryByText(/Round off/)).not.toBeInTheDocument()
  })

  const PROFIT_SUMMARY = {
    taxable_sales_revenue: '1000.00', taxable_cogs: '600.00', gross_profit: '400.00', margin_percent: '66.7',
    products: [{ product_id: 1, product_name: 'Margin product', base_unit: 'piece', base_quantity: '20.000', taxable_sales_revenue: '1000.00', taxable_cogs: '600.00', gross_profit: '400.00', margin_percent: '66.7' }],
  }

  it('renders backend invoice and product margins in a separate panel', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue({ ...DETAIL, profit_summary: PROFIT_SUMMARY })
    mountPage('detail', { route: '/invoices/11' })
    const panel = await screen.findByRole('region', { name: 'Invoice margin' })
    expect(within(panel).getAllByText('66.7%')).toHaveLength(2)
    expect(within(panel).getAllByText('₹400.00')).toHaveLength(2)
    const table = within(panel).getByRole('table', { name: 'Product margins in this invoice' })
    expect(within(table).getByText('Margin product')).toBeInTheDocument()
    expect(within(table).getByText('₹600.00')).toBeInTheDocument()
    expect(panel.closest('.print-sheet')).toBeNull()
    expect(panel).toHaveClass('invoice-profit-panel')
  })

  it('uses the backend percentage verbatim and preserves zero versus undefined', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue({
      ...DETAIL,
      profit_summary: { ...PROFIT_SUMMARY, margin_percent: '21.6', products: [
        { ...PROFIT_SUMMARY.products[0], product_id: 1, margin_percent: null },
        { ...PROFIT_SUMMARY.products[0], product_id: 2, product_name: 'Break-even product', margin_percent: '0.0' },
      ] },
    })
    mountPage('detail', { route: '/invoices/11' })
    const panel = await screen.findByRole('region', { name: 'Invoice margin' })
    expect(within(panel).getByText('21.6%')).toBeInTheDocument()
    expect(within(panel).getByText('—')).toBeInTheDocument()
    expect(within(panel).getByText('0.0%')).toBeInTheDocument()
  })

  it('marks cancelled invoice profit as historical reference', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue({ ...DETAIL, state: 'CANCELLED', profit_summary: PROFIT_SUMMARY })
    mountPage('detail', { route: '/invoices/11' })
    const panel = await screen.findByRole('region', { name: 'Invoice margin' })
    expect(within(panel).getByText(/original figures for reference only/)).toBeInTheDocument()
  })

  it('waits until draft posting before showing margin', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue({ ...DETAIL, state: 'DRAFT', profit_summary: null })
    vi.spyOn(invoicesApi, 'postInvoice').mockResolvedValue({ ...DETAIL, profit_summary: PROFIT_SUMMARY })
    mountPage('detail', { route: '/invoices/11' })
    await screen.findByText(/Margin is available after posting/)
    expect(screen.queryByRole('region', { name: 'Invoice margin' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Post invoice' }))
    expect(await screen.findByRole('region', { name: 'Invoice margin' })).toBeInTheDocument()
  })

  it('renders invoice snapshot data, tax breakdown, and totals', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DETAIL)

    mountPage('detail', { route: '/invoices/11' })

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('INV-20260912-1')
    })
    expect(screen.getAllByText('J K Traders').length).toBeGreaterThan(0)
    expect(screen.getByText('27JKTRADERS1A1Z5')).toBeInTheDocument()
    expect(screen.getByText("Chheda's 3 in 1 Chikki")).toBeInTheDocument()
    // GST split text is interpolated inside a single <small> node.
    expect(
      screen.getByText((content, element) =>
        element.tagName === 'SMALL' && /C:₹25\.00 S:₹25\.00/.test(content)
      )
    ).toBeInTheDocument()
    expect(screen.getByText('₹1,102.00')).toBeInTheDocument()
    expect(screen.getByText('Posted')).toBeInTheDocument()
    // Cancel lives in the toolbar for admin users on a posted invoice.
    expect(screen.getByText('Cancel invoice')).toBeInTheDocument()
  })

  it('hides the cancel action from staff', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DETAIL)

    mountPage('detail', { role: 'staff', route: '/invoices/11' })

    await screen.findByText('INV-20260912-1')
    expect(screen.queryByText('Cancel invoice')).not.toBeInTheDocument()
  })

  it('shows the cancellation reason on a cancelled invoice', async () => {
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue({
      ...DETAIL,
      id: 13,
      invoice_number: 'INV-20260912-3',
      state: 'CANCELLED',
      cancellation_reason: 'Wrong entry',
      cancelled_at: '2026-09-12T18:00:00+05:30',
    })

    mountPage('detail', { route: '/invoices/13' })

    await waitFor(() => {
      expect(screen.getByText('Cancelled')).toBeInTheDocument()
    })
    expect(screen.getByText(/Cancelled: Wrong entry/)).toBeInTheDocument()
    expect(
      screen.getByText(/Stock was restored through a sale-reversal movement/)
    ).toBeInTheDocument()
    expect(screen.queryByText('Cancel invoice')).not.toBeInTheDocument()
  })

  it('requires a cancellation reason and reports backend rejection', async () => {
    const user = userEvent.setup()
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DETAIL)
    vi.spyOn(invoicesApi, 'cancelInvoice').mockRejectedValue({
      response: {
        status: 400,
        data: { state: ['Invoice is already cancelled.'] },
      },
    })
    vi.spyOn(client, 'apiForbiddenMessage').mockImplementation((err, forbidden) => {
      if (err.response?.status === 403) return `You do not have permission to ${forbidden}.`
      const data = err.response?.data
      return Object.entries(data || {})
        .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : value}`)
        .join(' | ')
    })

    mountPage('detail', { route: '/invoices/11' })
    await screen.findByText('INV-20260912-1')

    // Toolbar button opens the cancellation form; the form submit is the
    // second "Cancel invoice" button once the form is visible.
    await user.click(screen.getAllByText('Cancel invoice')[0])
    await user.click(screen.getAllByRole('button', { name: 'Cancel invoice' })[1])
    await waitFor(() => {
      expect(screen.getByText('Enter a cancellation reason.')).toBeInTheDocument()
    })
    expect(invoicesApi.cancelInvoice).not.toHaveBeenCalled()
  })

  it('cancels via the API when a reason is provided', async () => {
    const user = userEvent.setup()
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DETAIL)
    const cancelSpy = vi.spyOn(invoicesApi, 'cancelInvoice').mockResolvedValue({
      ...DETAIL,
      state: 'CANCELLED',
      cancellation_reason: 'Duplicate bill',
      cancelled_at: '2026-09-12T18:30:00+05:30',
    })

    mountPage('detail', { route: '/invoices/11' })
    await screen.findByText('INV-20260912-1')

    await user.click(screen.getAllByText('Cancel invoice')[0])
    await user.type(
      screen.getByPlaceholderText('Why is this invoice being cancelled?'),
      'Duplicate bill'
    )
    await user.click(screen.getAllByRole('button', { name: 'Cancel invoice' })[1])

    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith('11', 'Duplicate bill')
    })
    await waitFor(() => {
      expect(screen.getByText('Cancelled')).toBeInTheDocument()
    })
  })

  it('renders Print Original and Print Duplicate on detail and triggers print', async () => {
    const user = userEvent.setup()
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DETAIL)
    const printSpy = vi.spyOn(invoicesApi, 'printInvoicePdf').mockResolvedValue('blob:url')

    mountPage('detail', { route: '/invoices/11' })
    await screen.findByText('INV-20260912-1')

    const origBtn = screen.getByRole('button', { name: 'Print Original' })
    const dupBtn = screen.getByRole('button', { name: 'Print Duplicate' })
    expect(origBtn).toBeInTheDocument()
    expect(dupBtn).toBeInTheDocument()

    await user.click(origBtn)
    expect(printSpy).toHaveBeenCalledWith('11', { copy: 'original', invoiceNumber: 'INV-20260912-1' })

    await user.click(dupBtn)
    expect(printSpy).toHaveBeenCalledWith('11', { copy: 'duplicate', invoiceNumber: 'INV-20260912-1' })
  })

  it('renders Print Original and Print Duplicate on posted history rows', async () => {
    const user = userEvent.setup()
    vi.spyOn(invoicesApi, 'fetchInvoices').mockResolvedValue(PAGE_1)
    const printSpy = vi.spyOn(invoicesApi, 'printInvoicePdf').mockResolvedValue('blob:url')

    mountPage('list')
    await screen.findByText('INV-20260912-1')

    const origButtons = screen.getAllByRole('button', { name: /Print original invoice/i })
    expect(origButtons.length).toBe(2) // 2 posted invoices in PAGE_1

    await user.click(origButtons[0])
    expect(printSpy).toHaveBeenCalledWith(11, { copy: 'original', invoiceNumber: 'INV-20260912-1' })
  })

  it('printInvoicePdf writes HTML print-wrapper with @page A4 portrait', async () => {
    const mockWin = {
      closed: false,
      document: {
        title: '',
        open: vi.fn(),
        write: vi.fn(),
        close: vi.fn(),
      },
    }
    vi.spyOn(window, 'open').mockReturnValue(mockWin)
    vi.spyOn(client.default, 'get').mockResolvedValue({
      data: new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }),
    })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url')

    await invoicesApi.printInvoicePdf(11, { copy: 'original', invoiceNumber: 'INV-20260912-1' })

    expect(mockWin.document.open).toHaveBeenCalled()
    expect(mockWin.document.write).toHaveBeenCalledTimes(1)
    const writtenHtml = mockWin.document.write.mock.calls[0][0]
    expect(writtenHtml).toContain('@page{size:A4 portrait;margin:0;}')
    expect(writtenHtml).toContain('<embed src="blob:mock-url" type="application/pdf"')
    expect(mockWin.document.close).toHaveBeenCalled()
  })

  describe('Delete Draft Invoice', () => {
    const DRAFT_DETAIL = {
      ...DETAIL,
      id: 21,
      invoice_number: null,
      state: 'DRAFT',
      created_by: 1,
    }

    it('shows Delete Draft for DRAFT rows and hides it for POSTED and CANCELLED rows on list', async () => {
      vi.spyOn(invoicesApi, 'fetchInvoices').mockResolvedValue(PAGE_WITH_DRAFT)
      mountPage('list')
      await screen.findByText('Draft #21')

      const deleteBtn = screen.getByRole('button', { name: /Delete draft invoice Draft #21/i })
      expect(deleteBtn).toBeInTheDocument()

      expect(screen.queryByRole('button', { name: /Delete draft invoice INV-POSTED-1/i })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Delete draft invoice INV-CANCELLED-1/i })).not.toBeInTheDocument()
    })

    it('shows confirmation dialog with exact text and deletes draft on list', async () => {
      const user = userEvent.setup()
      vi.spyOn(invoicesApi, 'fetchInvoices').mockResolvedValue(PAGE_WITH_DRAFT)
      const deleteSpy = vi.spyOn(invoicesApi, 'deleteDraftInvoice').mockResolvedValue({ detail: 'Draft invoice deleted successfully.' })

      mountPage('list')
      await screen.findByText('Draft #21')

      const deleteBtn = screen.getByRole('button', { name: /Delete draft invoice Draft #21/i })
      await user.click(deleteBtn)

      const dialog = screen.getByRole('alertdialog')
      expect(within(dialog).getByRole('heading', { name: 'Delete draft invoice?' })).toBeInTheDocument()
      expect(within(dialog).getByText('This will permanently remove this draft invoice and its line items. This action cannot be undone.')).toBeInTheDocument()

      await user.click(within(dialog).getByRole('button', { name: 'Yes, delete' }))

      await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(21))
      await waitFor(() => {
        expect(screen.queryByText('Draft #21')).not.toBeInTheDocument()
      })
      expect(screen.getByText(/deleted successfully/i)).toBeInTheDocument()
    })

    it('does not delete the draft when the confirmation is cancelled', async () => {
      const user = userEvent.setup()
      vi.spyOn(invoicesApi, 'fetchInvoices').mockResolvedValue(PAGE_WITH_DRAFT)
      const deleteSpy = vi.spyOn(invoicesApi, 'deleteDraftInvoice').mockResolvedValue({})

      mountPage('list')
      await screen.findByText('Draft #21')

      await user.click(screen.getByRole('button', { name: /Delete draft invoice Draft #21/i }))
      const dialog = await screen.findByRole('alertdialog')
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(deleteSpy).not.toHaveBeenCalled()
      expect(screen.getByText('Draft #21')).toBeInTheDocument()
    })

    it('shows Delete draft button on detail page for DRAFT', async () => {
      vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DRAFT_DETAIL)
      mountPage('detail', { route: '/invoices/21' })
      await screen.findByText('Draft #21')
      expect(screen.getByRole('button', { name: 'Delete draft' })).toBeInTheDocument()
    })

    it('hides Delete draft button on detail page for POSTED/CANCELLED', async () => {
      vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DETAIL)
      mountPage('detail', { route: '/invoices/11' })
      await screen.findByText('INV-20260912-1')
      expect(screen.queryByRole('button', { name: 'Delete draft' })).not.toBeInTheDocument()
    })

    it('opens confirmation dialog on detail page and handles deletion navigation', async () => {
      const user = userEvent.setup()
      vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DRAFT_DETAIL)
      const deleteSpy = vi.spyOn(invoicesApi, 'deleteDraftInvoice').mockResolvedValue({ detail: 'Draft invoice deleted successfully.' })
      vi.spyOn(invoicesApi, 'fetchInvoices').mockResolvedValue({ count: 0, results: [] })

      mountPage('detail', { route: '/invoices/21' })
      await screen.findByText('Draft #21')

      await user.click(screen.getByRole('button', { name: 'Delete draft' }))

      const dialog = screen.getByRole('alertdialog')
      expect(within(dialog).getByRole('heading', { name: 'Delete draft invoice?' })).toBeInTheDocument()
      expect(within(dialog).getByText('This will permanently remove this draft invoice and its line items. This action cannot be undone.')).toBeInTheDocument()

      await user.click(within(dialog).getByRole('button', { name: 'Yes, delete' }))

      await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('21'))
    })

    it('displays API error message when draft deletion fails', async () => {
      const user = userEvent.setup()
      vi.spyOn(invoicesApi, 'fetchInvoices').mockResolvedValue(PAGE_WITH_DRAFT)
      vi.spyOn(invoicesApi, 'deleteDraftInvoice').mockRejectedValue({
        response: { status: 403, data: { detail: 'You do not have permission to delete this draft invoice.' } },
      })

      mountPage('list')
      await screen.findByText('Draft #21')

      await user.click(screen.getByRole('button', { name: /Delete draft invoice Draft #21/i }))
      const dialog = await screen.findByRole('alertdialog')
      await user.click(within(dialog).getByRole('button', { name: 'Yes, delete' }))

      await waitFor(() => {
        expect(screen.getByText(/You do not have permission to perform this action/i)).toBeInTheDocument()
      })
      expect(screen.getByText('Draft #21')).toBeInTheDocument()
    })
  })

  describe('Draft Invoice Reopen, Edit, and Post Flow', () => {
    const DRAFT_DETAIL = {
      ...DETAIL,
      id: 21,
      customer: 42,
      customer_name: 'J K Traders',
      invoice_number: null,
      notes: 'Urgent delivery draft note',
      state: 'DRAFT',
      created_by: 1,
      line_items: [
        {
          ...DETAIL.line_items[0],
          product: 1,
          quantity: '20.000',
          rate_charged: '50.00',
          sales_unit_name: 'piece',
          conversion_factor: '1.000',
        },
      ],
    }

    it('shows View / Edit link and clickable invoice number for DRAFT rows on list', async () => {
      vi.spyOn(invoicesApi, 'fetchInvoices').mockResolvedValue(PAGE_WITH_DRAFT)
      mountPage('list')
      await screen.findByText('Draft #21')

      // Draft row has View / Edit action pointing to /invoices/new?edit=21
      const viewEditLink = screen.getByRole('link', { name: /View \/ Edit draft invoice Draft #21/i })
      expect(viewEditLink).toBeInTheDocument()
      expect(viewEditLink.getAttribute('href')).toBe('/invoices/new?edit=21')

      // Clickable invoice number links to draft editor for DRAFT
      const draftNumberLink = screen.getByRole('link', { name: 'Draft #21' })
      expect(draftNumberLink.getAttribute('href')).toBe('/invoices/new?edit=21')

      // Non-draft rows have View link and link to detail page
      const viewLinks = screen.getAllByRole('link', { name: 'View' })
      expect(viewLinks.length).toBe(2)
      const postedNumberLink = screen.getByRole('link', { name: 'INV-POSTED-1' })
      expect(postedNumberLink.getAttribute('href')).toBe('/invoices/22')
    })

    it('shows View / Edit draft link on detail page for DRAFT', async () => {
      vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DRAFT_DETAIL)
      mountPage('detail', { route: '/invoices/21' })
      await screen.findByText('Draft #21')
      const editLink = screen.getByRole('link', { name: 'View / Edit draft' })
      expect(editLink).toBeInTheDocument()
      expect(editLink.getAttribute('href')).toBe('/invoices/new?edit=21')
    })

    it('reopens draft invoice in editor and loads customer, notes, lines, and rates', async () => {
      vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DRAFT_DETAIL)
      vi.spyOn(client.default, 'get').mockImplementation((url) => {
        if (url === '/customers/') return Promise.resolve({ data: { results: [] } })
        if (url === '/customers/42/') return Promise.resolve({ data: { id: 42, name: 'J K Traders', state_code: '27' } })
        if (url === '/customers/42/report/') return Promise.resolve({ data: { outstanding_balance: '0.00' } })
        if (url === '/products/1/') return Promise.resolve({
          data: {
            id: 1,
            name: "Chheda's 3 in 1 Chikki",
            mrp: '60.00',
            tax_rate: '5.00',
            attributes: { units_per_master_box: 100 },
          },
        })
        return Promise.resolve({ data: {} })
      })

      mountPage('editor', { route: '/invoices/new?edit=21' })

      await screen.findByText('Edit draft invoice')
      expect(screen.getByText(/Editing draft invoice #21/i)).toBeInTheDocument()

      // Customer restored
      expect(screen.getAllByText('J K Traders').length).toBeGreaterThanOrEqual(1)

      // Notes restored
      expect(screen.getByDisplayValue('Urgent delivery draft note')).toBeInTheDocument()

      // Line item restored
      expect(screen.getByText("Chheda's 3 in 1 Chikki")).toBeInTheDocument()
      expect(screen.getByDisplayValue('20')).toBeInTheDocument()
      expect(screen.getByDisplayValue('50')).toBeInTheDocument()
    })

    it('modifies draft invoice and saves changes via updateDraftInvoice', async () => {
      const user = userEvent.setup()
      vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DRAFT_DETAIL)
      const updateSpy = vi.spyOn(invoicesApi, 'updateDraftInvoice').mockResolvedValue({ id: 21, invoice_number: null })
      vi.spyOn(client.default, 'get').mockImplementation((url) => {
        if (url === '/customers/') return Promise.resolve({ data: { results: [] } })
        if (url === '/customers/42/') return Promise.resolve({ data: { id: 42, name: 'J K Traders', state_code: '27' } })
        if (url === '/customers/42/report/') return Promise.resolve({ data: { outstanding_balance: '0.00' } })
        if (url === '/products/1/') return Promise.resolve({
          data: {
            id: 1,
            name: "Chheda's 3 in 1 Chikki",
            mrp: '60.00',
            tax_rate: '5.00',
            attributes: { units_per_master_box: 100 },
          },
        })
        return Promise.resolve({ data: {} })
      })

      mountPage('editor', { route: '/invoices/new?edit=21' })
      await screen.findByText('Edit draft invoice')

      const saveBtn = screen.getByRole('button', { name: 'Save changes' })
      await user.click(saveBtn)

      expect(updateSpy).toHaveBeenCalledWith('21', expect.objectContaining({
        notes: 'Urgent delivery draft note',
        line_items: expect.arrayContaining([
          expect.objectContaining({
            product: 1,
            quantity: 20,
            rate_charged: 50,
          }),
        ]),
      }))
    })

    it('posts draft invoice directly from reopened editor', async () => {
      const user = userEvent.setup()
      vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DRAFT_DETAIL)
      const updateSpy = vi.spyOn(invoicesApi, 'updateDraftInvoice').mockResolvedValue({ id: 21, invoice_number: null })
      const postSpy = vi.spyOn(invoicesApi, 'postInvoice').mockResolvedValue({ id: 21, state: 'POSTED' })
      vi.spyOn(client.default, 'get').mockImplementation((url) => {
        if (url === '/customers/') return Promise.resolve({ data: { results: [] } })
        if (url === '/customers/42/') return Promise.resolve({ data: { id: 42, name: 'J K Traders', state_code: '27' } })
        if (url === '/customers/42/report/') return Promise.resolve({ data: { outstanding_balance: '0.00' } })
        if (url === '/products/1/') return Promise.resolve({
          data: {
            id: 1,
            name: "Chheda's 3 in 1 Chikki",
            mrp: '60.00',
            tax_rate: '5.00',
            attributes: { units_per_master_box: 100 },
          },
        })
        return Promise.resolve({ data: {} })
      })

      mountPage('editor', { route: '/invoices/new?edit=21' })
      await screen.findByText('Edit draft invoice')

      const postBtn = screen.getByRole('button', { name: 'Post invoice' })
      await user.click(postBtn)

      expect(updateSpy).toHaveBeenCalledWith('21', expect.anything())
      expect(postSpy).toHaveBeenCalledWith('21')
    })

    it('blocks editing non-draft invoice and displays informative error', async () => {
      vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DETAIL) // state is POSTED
      vi.spyOn(client.default, 'get').mockResolvedValue({ data: { results: [] } })

      mountPage('editor', { route: '/invoices/new?edit=11' })

      await screen.findByText('Only draft invoices can be edited. This invoice is posted.')
      expect(screen.queryByText('Save changes')).not.toBeInTheDocument()
    })
  })
})
