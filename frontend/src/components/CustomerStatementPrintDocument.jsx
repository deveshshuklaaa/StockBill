import StockBillLogo from './StockBillLogo'
import { formatDate } from '../utils/format'

const TYPE_LABELS = {
  OPENING: 'Opening balance',
  INVOICE: 'Invoice',
  PAYMENT: 'Payment',
  PAYMENT_REVERSAL: 'Payment reversal',
  CREDIT_NOTE: 'Credit note',
  DEBIT_NOTE: 'Debit note',
}

function amount(value) {
  return Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// Due when the customer owes the shop, Advance when they have paid ahead.
export function balanceLabel(value) {
  const n = Number(value || 0)
  if (n === 0) return '0.00 Settled'
  return `${amount(Math.abs(n))} ${n > 0 ? 'Due' : 'Advance'}`
}

/**
 * Print-only statement of account for one customer, built verbatim from the
 * customer report (statement rows, running balances and totals all come from
 * the backend). Hidden on screen; mounted only while printing.
 */
export default function CustomerStatementPrintDocument({ customer, report }) {
  const business = report?.business || {}
  const rows = report?.statement || []
  const hasBroughtForward = Boolean(report?.statement_from)
  const totalDebit = rows.reduce((sum, row) => sum + Number(row.debit || 0), 0)
  const totalCredit = rows.reduce((sum, row) => sum + Number(row.credit || 0), 0)
  const closing = report?.statement_closing_balance
  const current = report?.statement_current_balance ?? report?.outstanding_balance
  const showCurrent = Number(current) !== Number(closing)
  const billing = customer.billing_address || ''
  // Older addresses often already end with the state and pincode.
  const address = [billing, ...[customer.state, customer.pincode].filter((bit) => bit && !billing.includes(bit))].filter(Boolean).join(', ')
  const shopLine = [business.registered_address, business.gstin && `GSTIN ${business.gstin}`, business.phone].filter(Boolean).join(' · ')

  return (
    <div className="printable-statement" data-testid="customer-statement-print" aria-hidden="true">
      <header className="statement-doc-head">
        <div>
          <h1>{business.business_name || ''}</h1>
          {shopLine && <p>{shopLine}</p>}
        </div>
        <h2>Statement of account</h2>
      </header>
      <dl className="statement-doc-meta">
        <div><dt>Customer</dt><dd>{customer.name}</dd></div>
        <div><dt>GSTIN</dt><dd>{customer.gstin || 'Unregistered'}</dd></div>
        <div><dt>Contact</dt><dd>{customer.contact_info || '—'}</dd></div>
        <div><dt>Address</dt><dd>{address || '—'}</dd></div>
        <div><dt>Period</dt><dd>{report?.statement_from ? formatDate(report.statement_from) : 'Start'} to {formatDate(report?.statement_to) || 'today'}</dd></div>
      </dl>
      <table className="statement-doc-table">
        <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
        <tbody>
          {hasBroughtForward && <tr><td>{formatDate(report.statement_from)}</td><td>Brought forward</td><td>Balance of earlier entries</td><td className="num" /><td className="num" /><td className="num">{balanceLabel(report.statement_opening_balance)}</td></tr>}
          {rows.map((row, index) => <tr key={index}>
            <td>{row.date ? formatDate(row.date) : '—'}</td>
            <td>{TYPE_LABELS[row.type] || row.type}</td>
            <td>{row.reference}</td>
            <td className="num">{row.debit != null ? amount(row.debit) : ''}</td>
            <td className="num">{row.credit != null ? amount(row.credit) : ''}</td>
            <td className="num">{balanceLabel(row.balance)}</td>
          </tr>)}
        </tbody>
        <tfoot>
          <tr><td colSpan={3}>Closing balance{report?.statement_to ? ` as of ${formatDate(report.statement_to)}` : ''}</td><td className="num">{amount(totalDebit)}</td><td className="num">{amount(totalCredit)}</td><td className="num" data-testid="statement-closing">{balanceLabel(closing)}</td></tr>
          {showCurrent && <tr><td colSpan={5}>Current outstanding (all entries to date)</td><td className="num" data-testid="statement-current">{balanceLabel(current)}</td></tr>}
        </tfoot>
      </table>
      <p className="statement-doc-note">Debit = billed to the customer; Credit = received or credited. Balance above zero is Due; below zero is an Advance.</p>
      <div className="statement-doc-brand">
        <span>Generated with</span>
        <StockBillLogo iconSize={16} textSize={12} />
      </div>
    </div>
  )
}
