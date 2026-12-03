import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { exportGstr1HsnReportXlsx, fetchGstr1HsnReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import { startOfMonth, today } from '../../components/ReportsShared'

function money(value) {
  return Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function qty(value) {
  return Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })
}

const BANNER_OK = { border: '1px solid #b9d8c2', background: '#eef7f0', color: '#1e6b3a', padding: '10px 13px', fontSize: '13px' }
const BANNER_ALERT = { border: '1px solid #edc3bd', background: '#fff2ef', color: '#883e36', padding: '10px 13px', fontSize: '13px', fontWeight: 600 }

const SECTION_ROWS = [
  ['B2B invoices (Table 4A)', (r) => r.b2b.total, true],
  ['B2C Large (Table 5)', (r) => r.b2cl.total, true],
  ['B2C Small (Table 7)', (r) => r.b2cs.total, true],
  ['Nil Rated/Exempted', (r) => r.nil_rated.total, false],
  ['Export Invoices', (r) => r.export_invoices, false],
  ['Tax Liability on Advance', (r) => r.advance_liability, false],
  ['Set-off Tax on Advance', (r) => r.advance_setoff, false],
]

function TotalsCells({ totals, showValue = true }) {
  return (
    <>
      <td className="numeric">{showValue && totals.invoice_value != null ? `₹${money(totals.invoice_value)}` : ''}</td>
      <td className="numeric">{qty(totals.quantity)}</td>
      <td className="numeric">₹{money(totals.taxable)}</td>
      <td className="numeric">₹{money(totals.sgst)}</td>
      <td className="numeric">₹{money(totals.cgst)}</td>
      <td className="numeric">₹{money(totals.igst)}</td>
      <td className="numeric">₹{money(totals.total_gst)}</td>
    </>
  )
}

export default function Gstr1HsnReportPage() {
  const [fromInput, setFromInput] = useState(startOfMonth())
  const [toInput, setToInput] = useState(today())
  const [range, setRange] = useState({ from: startOfMonth(), to: today() })
  const [report, setReport] = useState(null)
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    setBusy(true)
    setError('')
    fetchGstr1HsnReport(range)
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err)) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range])

  function changeFrom(event) {
    setFromInput(event.target.value)
    if (event.target.value && toInput) setRange({ from: event.target.value, to: toInput })
  }

  function changeTo(event) {
    setToInput(event.target.value)
    if (fromInput && event.target.value) setRange({ from: fromInput, to: event.target.value })
  }

  async function handleExport() {
    try {
      setExporting(true)
      await exportGstr1HsnReportXlsx({ from: report?.from || range.from, to: report?.to || range.to })
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  const recon = report?.reconciliation
  const hsnRows = report ? [...report.hsn_summary.b2b.map((e) => ({ ...e, bucket: 'B2B' })), ...report.hsn_summary.b2c.map((e) => ({ ...e, bucket: 'B2C' }))] : []

  return (
    <section className="page-section">
      <header className="page-header">
        <div>
          <p className="eyebrow">Reports / GST</p>
          <h1>GSTR-1 HSN-wise Sales</h1>
          <p className="page-subtitle">
            Filing report for the CA in the Marg GST_DETAIL layout. Posted invoices only, from stored invoice figures.
          </p>
        </div>
      </header>

      <StatusMessage>{error}</StatusMessage>

      <div className="table-frame">
        <div className="table-meta" style={{ flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
          <div className="filter-row report-filters" style={{ margin: 0, display: 'inline-flex', flexWrap: 'wrap', gap: '8px' }}>
            <label className="filter-field">
              From Date
              <input type="date" value={fromInput} onChange={changeFrom} aria-label="From Date" />
            </label>
            <label className="filter-field">
              To Date
              <input type="date" value={toInput} onChange={changeTo} aria-label="To Date" />
            </label>
          </div>
          <div style={{ marginLeft: 'auto' }}>
            <button type="button" className="action-button primary" onClick={handleExport} disabled={!report || busy || exporting}>
              {exporting ? 'Exporting...' : 'Export Excel (for CA)'}
            </button>
          </div>
        </div>

        {busy && <div className="loading-state">Generating report...</div>}

        {!busy && report && (
          <div style={{ display: 'grid', gap: '16px', padding: '16px 20px' }}>
            <div>
              <strong>{report.seller.business_name}</strong> · GSTIN {report.seller.gstin || '-'}
              <div>{report.title}</div>
            </div>

            {recon && recon.ok && (
              <div role="status" style={BANNER_OK}>
                Ties out: all {recon.checks.length} checks match the posted invoices.
              </div>
            )}
            {report.flags.map((flag) => (
              <div key={flag} role="alert" style={BANNER_ALERT}>{flag}</div>
            ))}
            <p style={{ margin: 0, color: '#55695e', fontSize: '13px' }}>{report.notes[0]}</p>

            <div className="table-scroll" style={{ overflowX: 'auto' }}>
              <table className="report-table" style={{ width: '100%', minWidth: '900px' }}>
                <thead>
                  <tr>
                    <th>Section</th>
                    <th className="numeric">Invoice Value</th>
                    <th className="numeric">Quantity</th>
                    <th className="numeric">Taxable</th>
                    <th className="numeric">SGST</th>
                    <th className="numeric">CGST</th>
                    <th className="numeric">IGST</th>
                    <th className="numeric">Total GST</th>
                  </tr>
                </thead>
                <tbody>
                  {SECTION_ROWS.map(([label, pick, showValue]) => (
                    <tr key={label}>
                      <td>{label}{pick(report).invoice_count != null ? ` (${pick(report).invoice_count})` : ''}</td>
                      <TotalsCells totals={pick(report)} showValue={showValue} />
                    </tr>
                  ))}
                  <tr style={{ fontWeight: 700 }}>
                    <td>Gross Total ({report.gross_total.invoice_count} invoices)</td>
                    <TotalsCells totals={report.gross_total} />
                  </tr>
                  <tr>
                    <td>Credit notes issued in period ({report.credit_notes.total.note_count})</td>
                    <TotalsCells totals={report.credit_notes.total} />
                  </tr>
                  <tr style={{ fontWeight: 700 }}>
                    <td>Net Total (after credit notes)</td>
                    <TotalsCells totals={report.net_total} />
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="table-scroll" style={{ overflowX: 'auto' }}>
              <h2 style={{ fontSize: '15px' }}>HSN Summary (sales, Table 12)</h2>
              <table className="report-table" style={{ width: '100%', minWidth: '900px' }} aria-label="HSN Summary">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>HSN</th>
                    <th>Description</th>
                    <th>UQC</th>
                    <th className="numeric">Total Qty</th>
                    <th className="numeric">Total Value</th>
                    <th className="numeric">Rate %</th>
                    <th className="numeric">Taxable Value</th>
                    <th className="numeric">IGST</th>
                    <th className="numeric">CGST</th>
                    <th className="numeric">SGST</th>
                  </tr>
                </thead>
                <tbody>
                  {hsnRows.length === 0 && (
                    <tr><td colSpan={11}>No posted sales in this period.</td></tr>
                  )}
                  {hsnRows.map((entry) => (
                    <tr key={`${entry.bucket}-${entry.hsn}-${entry.uqc}-${entry.rate}`}>
                      <td>{entry.bucket}</td>
                      <td style={entry.hsn_blank ? { color: '#9c0006', fontWeight: 700 } : undefined}>{entry.hsn || 'BLANK HSN'}</td>
                      <td>{entry.description}</td>
                      <td>{entry.uqc}</td>
                      <td className="numeric">{qty(entry.quantity)}</td>
                      <td className="numeric">₹{money(entry.amount)}</td>
                      <td className="numeric">{money(entry.rate)}</td>
                      <td className="numeric">₹{money(entry.taxable)}</td>
                      <td className="numeric">₹{money(entry.igst)}</td>
                      <td className="numeric">₹{money(entry.cgst)}</td>
                      <td className="numeric">₹{money(entry.sgst)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {report.blank_hsn.products.length > 0 && (
              <div>
                <h2 style={{ fontSize: '15px' }}>Products with no HSN code ({report.blank_hsn.line_count} lines)</h2>
                <table className="report-table" aria-label="Blank HSN products">
                  <thead>
                    <tr><th>Product</th><th>HSN now in product master</th><th className="numeric">Lines</th><th className="numeric">Taxable</th><th>Invoices</th></tr>
                  </thead>
                  <tbody>
                    {report.blank_hsn.products.map((product) => (
                      <tr key={product.product_id}>
                        <td>{product.name}</td>
                        <td>{product.current_hsn || '(still blank)'}</td>
                        <td className="numeric">{product.line_count}</td>
                        <td className="numeric">₹{money(product.taxable)}</td>
                        <td>{product.invoices.join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {recon && (
              <details>
                <summary>Reconciliation checks ({recon.checks.filter((check) => check.ok).length}/{recon.checks.length} tie)</summary>
                <table className="report-table" aria-label="Reconciliation checks">
                  <thead><tr><th>Check</th><th className="numeric">Expected</th><th className="numeric">Report</th><th>Result</th></tr></thead>
                  <tbody>
                    {recon.checks.map((check) => (
                      <tr key={check.check}>
                        <td>{check.check}</td>
                        <td className="numeric">{String(check.expected)}</td>
                        <td className="numeric">{String(check.actual)}</td>
                        <td style={{ color: check.ok ? undefined : '#9c0006', fontWeight: check.ok ? 400 : 700 }}>{check.ok ? 'Ties' : 'Does not tie'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
