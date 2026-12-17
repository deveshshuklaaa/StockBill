import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CreditRiskHint from '../components/analytics/credit-risk/CreditRiskHint'
import NewInvoicePage from '../pages/NewInvoicePage'
import api from '../api/client'

const useAuth = vi.hoisted(() => vi.fn())
vi.mock('../context/AuthContext', () => ({ useAuth }))
vi.mock('../api/analytics', () => ({ fetchCreditRiskBand: vi.fn() }))

import { fetchCreditRiskBand } from '../api/analytics'

function setRole(role) {
  useAuth.mockImplementation(() => ({ user: { id: 1, role }, token: 't', loading: false }))
}

describe('CreditRiskHint', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setRole('staff')
  })

  it('shows the high text', async () => {
    fetchCreditRiskBand.mockResolvedValue({ customer_id: 7, band: 'high' })
    render(<CreditRiskHint customerId={7} active />)
    const note = await screen.findByRole('status')
    expect(note).toHaveTextContent('Credit risk: high. Check with the owner before giving more credit.')
    expect(note).toHaveTextContent('(smart rules, for information only)')
    expect(note).not.toHaveTextContent(/₹|\d|\bAI\b/)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(fetchCreditRiskBand).toHaveBeenCalledWith(7)
  })

  it('shows the medium text', async () => {
    fetchCreditRiskBand.mockResolvedValue({ customer_id: 7, band: 'medium' })
    render(<CreditRiskHint customerId={7} active />)
    expect(await screen.findByRole('status')).toHaveTextContent('Credit risk: medium. This customer has paid late before; consider collecting part payment.')
  })

  it.each(['low', 'unknown'])('renders nothing for %s', async (band) => {
    fetchCreditRiskBand.mockResolvedValue({ customer_id: 7, band })
    const { container } = render(<CreditRiskHint customerId={7} active />)
    await waitFor(() => expect(fetchCreditRiskBand).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('makes no request when inactive', () => {
    const { container } = render(<CreditRiskHint customerId={7} active={false} />)
    expect(fetchCreditRiskBand).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })

  it('makes no request without a customer id', () => {
    const { container } = render(<CreditRiskHint customerId={null} active />)
    expect(fetchCreditRiskBand).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing on error', async () => {
    fetchCreditRiskBand.mockRejectedValue(new Error('boom'))
    const { container } = render(<CreditRiskHint customerId={7} active />)
    await waitFor(() => expect(fetchCreditRiskBand).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('gives admins a See why link and staff none', async () => {
    fetchCreditRiskBand.mockResolvedValue({ customer_id: 7, band: 'high' })
    setRole('admin')
    const { unmount } = render(<CreditRiskHint customerId={7} active />)
    const link = await screen.findByRole('link', { name: 'See why' })
    expect(link).toHaveAttribute('href', '/customers/7')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    unmount()
    setRole('staff')
    render(<CreditRiskHint customerId={7} active />)
    await screen.findByRole('status')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('fetches once per customer id', async () => {
    fetchCreditRiskBand.mockResolvedValue({ customer_id: 7, band: 'high' })
    const { rerender } = render(<CreditRiskHint customerId={7} active />)
    await screen.findByRole('status')
    rerender(<CreditRiskHint customerId={7} active={false} />)
    rerender(<CreditRiskHint customerId={7} active />)
    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(fetchCreditRiskBand).toHaveBeenCalledTimes(1)
  })
})

describe('CreditRiskHint on NewInvoicePage', () => {
  it('appears only after switching to Credit', async () => {
    setRole('admin')
    fetchCreditRiskBand.mockResolvedValue({ customer_id: 42, band: 'high' })
    vi.spyOn(api, 'get').mockImplementation((url) => {
      if (url === '/customers/') return Promise.resolve({ data: { results: [{ id: 42, name: 'ABC Traders', customer_type: 'B2B', is_active: true, state: 'Maharashtra', state_code: '27' }] } })
      if (url === '/customers/42/report/') return Promise.resolve({ data: { outstanding_balance: '1500.00' } })
      return Promise.resolve({ data: {} })
    })
    const user = userEvent.setup()
    render(<MemoryRouter><NewInvoicePage /></MemoryRouter>)
    await user.type(await screen.findByLabelText('Search customer'), 'ABC')
    await user.click(await screen.findByText('ABC Traders'))
    expect(screen.queryByText(/Credit risk: high/)).toBeNull()
    expect(fetchCreditRiskBand).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Credit' }))
    expect(await screen.findByText(/Credit risk: high/)).toBeInTheDocument()
  })
})
