// App-wide toast: prominent, top-center, auto-dismisses after ~5s, can be
// closed by hand, and is how blocking submit errors (e.g. insufficient
// stock) are surfaced. The inline message stays as a fallback.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import api from '../api/client'
import * as invoicesApi from '../api/invoices'
import { TOAST_DURATION_MS, ToastProvider, useToast } from '../components/Toast'
import InvoiceDetailPage from '../pages/InvoiceDetailPage'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, username: 'admin', role: 'admin' }, token: 'tok', loading: false }),
}))

function Trigger({ message = 'Something broke.' }) {
  const toast = useToast()
  return <button type="button" onClick={() => toast.error(message)}>Fail</button>
}

function toastRegion() {
  return document.querySelector('.toast-region')
}

describe('ToastProvider', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows an error toast and auto-dismisses it after about 5 seconds', () => {
    render(<ToastProvider><Trigger /></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Fail' }))
    const toast = within(toastRegion()).getByRole('alert')
    expect(toast).toHaveTextContent('Something broke.')
    act(() => { vi.advanceTimersByTime(TOAST_DURATION_MS - 100) })
    expect(within(toastRegion()).queryByRole('alert')).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(200) })
    expect(within(toastRegion()).queryByRole('alert')).not.toBeInTheDocument()
    expect(TOAST_DURATION_MS).toBe(5000)
  })

  it('can be closed by hand', () => {
    render(<ToastProvider><Trigger /></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Fail' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }))
    expect(within(toastRegion()).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not stack copies of the same message', () => {
    render(<ToastProvider><Trigger /></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Fail' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fail' }))
    expect(within(toastRegion()).getAllByRole('alert')).toHaveLength(1)
  })

  it('is a harmless no-op outside a provider', () => {
    render(<Trigger />)
    expect(() => fireEvent.click(screen.getByRole('button', { name: 'Fail' }))).not.toThrow()
    expect(toastRegion()).toBeNull()
  })
})

describe('Blocking submit errors use the toast', () => {
  const DRAFT = {
    id: 12, invoice_number: null, invoice_date: '2026-12-01', state: 'DRAFT',
    payment_type: 'cash', payment_status: 'paid', tax_mode: 'exclusive', place_of_supply: '27',
    customer_name: 'Walk-in', total_amount: '500.00', round_off: '0.00', source_warehouse: null,
    line_items: [{ id: 601, product: 7, product_name: 'Mixture 100', base_quantity: '50.000', base_unit_snapshot: 'piece', quantity: '50.000', rate_charged: '10.00', line_total: '500.00' }],
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(invoicesApi, 'fetchInvoice').mockResolvedValue(DRAFT)
    vi.spyOn(invoicesApi, 'fetchCorrectionEligibility').mockResolvedValue({ eligible: false, reason: 'x' })
    vi.spyOn(api, 'get').mockResolvedValue({ data: {} })
  })

  it('shows an insufficient-stock error from posting as a readable toast and keeps the inline message', async () => {
    vi.spyOn(invoicesApi, 'postInvoice').mockRejectedValue({
      response: { status: 400, data: { line_items: ['Not enough stock for Mixture 100 — only 40 pieces available.'] } },
    })
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/invoices/12']}>
          <Routes><Route path="/invoices/:id" element={<InvoiceDetailPage />} /></Routes>
        </MemoryRouter>
      </ToastProvider>
    )
    const post = await waitFor(() => {
      const button = document.getElementById('post-draft-btn')
      expect(button).not.toBeNull()
      return button
    })
    fireEvent.click(post)
    const toast = await waitFor(() => within(toastRegion()).getByRole('alert'))
    expect(toast).toHaveTextContent('Not enough stock for Mixture 100 — only 40 pieces available.')
    expect(toast).not.toHaveTextContent('line_items')
    // Inline fallback is still rendered outside the toast region.
    const inline = screen.getAllByText('Not enough stock for Mixture 100 — only 40 pieces available.')
    expect(inline.length).toBe(2)
  })
})
