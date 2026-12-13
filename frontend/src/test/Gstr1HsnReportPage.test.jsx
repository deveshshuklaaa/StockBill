import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Gstr1HsnReportPage from '../pages/reports/Gstr1HsnReportPage'
import * as reportsApi from '../api/reports'

const useAuth = vi.hoisted(() =>
  vi.fn(() => ({ user: { id: 1, username: 'tester', role: 'staff' }, token: 'tok', loading: false }))
)
vi.mock('../context/AuthContext', () => ({ useAuth }))

const zero = { quantity: '0.000', amount: '0.00', taxable: '0.00', sgst: '0.00', cgst: '0.00', igst: '0.00', cess: '0.00', total_gst: '0.00' }

function report({ flags = [], ok = true, blank = [] } = {}) {
  return {
    from: '2026-11-01',
    to: '2026-11-30',
    title: 'GSTR1 DETAILS FOR THE PERIOD 01/11/2026 TO 30/11/2026',
    seller: { business_name: 'TEST TRADERS', gstin: '27AAAAA0000A1Z5', address: 'Mumbai' },
    status: flags.length || !ok ? 'attention' : 'ok',
    flags,
    notes: ['Credit notes: INCLUDED as negative adjustments.'],
    b2b: { rows: [], total: { ...zero, invoice_value: '1180.00', invoice_count: 1, quantity: '10.000', taxable: '1000.00', sgst: '90.00', cgst: '90.00', total_gst: '180.00' } },
    b2cl: { rows: [], total: { ...zero, invoice_value: '0.00', invoice_count: 0 } },
    b2cs: { rows: [], total: { ...zero, invoice_value: '0.00', invoice_count: 0 } },
    nil_rated: { total: zero, breakdown: [] },
    export_invoices: zero,
    advance_liability: zero,
    advance_setoff: zero,
    gross_total: { ...zero, invoice_value: '1180.00', invoice_count: 1, quantity: '10.000', taxable: '1000.00', sgst: '90.00', cgst: '90.00', total_gst: '180.00' },
    credit_notes: { included: true, rows: [], total: { ...zero, invoice_value: '0.00', note_count: 0 } },
    net_total: { ...zero, invoice_value: '1180.00', taxable: '1000.00', total_gst: '180.00' },
    hsn_summary: {
      b2b: [{ hsn: '4820', hsn_blank: false, description: 'Notebook', uqc: 'PCS-PIECES', rate: '18.00', quantity: '10.000', amount: '1180.00', taxable: '1000.00', igst: '0.00', cgst: '90.00', sgst: '90.00', cess: '0.00' }],
      b2c: [],
    },
    blank_hsn: { line_count: blank.length, products: blank },
    reconciliation: { ok, checks: [{ check: 'Gross Total taxable', expected: '1000.00', actual: ok ? '1000.00' : '999.00', ok }] },
  }
}

function mount() {
  return render(
    <MemoryRouter>
      <Gstr1HsnReportPage />
    </MemoryRouter>
  )
}

describe('Gstr1HsnReportPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('shows the period, tie-out banner, section totals and HSN summary', async () => {
    vi.spyOn(reportsApi, 'fetchGstr1HsnReport').mockResolvedValue(report())
    mount()
    expect(screen.getByRole('heading', { level: 1, name: /GSTR-1 HSN-wise Sales/i })).toBeInTheDocument()
    expect(await screen.findByText('GSTR1 DETAILS FOR THE PERIOD 01/11/2026 TO 30/11/2026')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Ties out: all 1 checks match')
    expect(screen.getByText(/Credit notes: INCLUDED/)).toBeInTheDocument()
    const gross = screen.getByText(/Gross Total \(1 invoices\)/).closest('tr')
    expect(within(gross).getByText('₹1,000.00')).toBeInTheDocument()
    const hsn = screen.getByRole('table', { name: 'HSN Summary' })
    expect(within(hsn).getByText('4820')).toBeInTheDocument()
    expect(within(hsn).getByText('PCS-PIECES')).toBeInTheDocument()
  })

  it('shows flags and the blank-HSN products', async () => {
    vi.spyOn(reportsApi, 'fetchGstr1HsnReport').mockResolvedValue(
      report({
        ok: false,
        flags: ['RECONCILIATION FAILED: the report does not tie to the posted invoices. DO NOT FILE.', '1 invoice line(s) in 1 product(s) have no HSN code.'],
        blank: [{ product_id: 7, name: 'Loose Item', current_hsn: '', line_count: 1, taxable: '50.00', invoices: ['A000004'] }],
      })
    )
    mount()
    const alerts = await screen.findAllByRole('alert')
    expect(alerts.map((alert) => alert.textContent)).toEqual([
      'RECONCILIATION FAILED: the report does not tie to the posted invoices. DO NOT FILE.',
      '1 invoice line(s) in 1 product(s) have no HSN code.',
    ])
    const blank = screen.getByRole('table', { name: 'Blank HSN products' })
    expect(within(blank).getByText('Loose Item')).toBeInTheDocument()
    expect(within(blank).getByText('(still blank)')).toBeInTheDocument()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('Does not tie')).toBeInTheDocument()
  })

  it('refetches on date change and exports the same period', async () => {
    const user = userEvent.setup()
    const fetchSpy = vi.spyOn(reportsApi, 'fetchGstr1HsnReport').mockResolvedValue(report())
    const exportSpy = vi.spyOn(reportsApi, 'exportGstr1HsnReportXlsx').mockResolvedValue()
    mount()
    const fromInput = screen.getByLabelText(/From Date/i)
    const toInput = screen.getByLabelText(/To Date/i)
    await user.clear(fromInput)
    await user.type(fromInput, '2026-11-01')
    await user.clear(toInput)
    await user.type(toInput, '2026-11-30')
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-11-30' }))
    await user.click(await screen.findByRole('button', { name: /Export Excel/i }))
    expect(exportSpy).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-11-30' })
  })
})
