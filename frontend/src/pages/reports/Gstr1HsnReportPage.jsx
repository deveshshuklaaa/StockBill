import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { exportGstr1HsnReportXlsx, fetchGstr1HsnReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import { DateRangeFields, ReportSummary, startOfMonth, today } from '../../components/ReportsShared'
import { dateRangeErrors } from '../../utils/validators'
import { useToast } from '../../components/Toast'
import { EmptyState, Icon, PageHeader, StatusBadge } from '../../components/ui'

function money(value) {
  return Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function qty(value) {
  return Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })
}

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
  const toast = useToast()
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

  // The report refreshes as soon as the range is valid.
  function changeFrom(value) {
    setFromInput(value)
    if (Object.keys(dateRangeErrors(value, toInput)).length === 0) setRange({ from: value, to: toInput })
  }

  function changeTo(value) {
    setToInput(value)
    if (Object.keys(dateRangeErrors(fromInput, value)).length === 0) setRange({ from: fromInput, to: value })
  }

  async function handleExport() {
    try {
      setExporting(true)
      await exportGstr1HsnReportXlsx({ from: report?.from || range.from, to: report?.to || range.to })
      toast.success('GSTR-1 HSN report downloaded.')
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  const recon = report?.reconciliation
  const hsnRows = report ? [...report.hsn_summary.b2b.map((e) => ({ ...e, bucket: 'B2B' })), ...report.hsn_summary.b2c.map((e) => ({ ...e, bucket: 'B2C' }))] : []

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Reports / GST"
        title="GSTR-1 HSN-wise Sales"
        subtitle="Filing report for the CA in the Marg GST_DETAIL layout. Posted invoices only, from stored invoice figures."
        actions={
          <button type="button" className="btn btn-primary" onClick={handleExport} disabled={!report || busy || exporting} aria-busy={exporting || undefined}>
            <Icon name="download" size={16} /> {exporting ? 'Exporting...' : 'Export Excel (for CA)'}
          </button>
        }
      />

      <StatusMessage>{error}</StatusMessage>

      <div className="report-filters" role="search" aria-label="Report filters">
        <DateRangeFields from={fromInput} to={toInput} onFrom={changeFrom} onTo={changeTo} fromLabel="From Date" toLabel="To Date" />
      </div>

      <div className="table-frame">
        <ReportSummary busy={busy}>{`${range.from} → ${range.to}`}</ReportSummary>

        {!busy && report && (
          <div className="report-body">
            <div className="report-meta">
              <div><strong>{report.seller.business_name}</strong> · GSTIN {report.seller.gstin || '-'}</div>
              <div>{report.title}</div>
            </div>

            <div className="report-banners">
              {recon && recon.ok && (
                <StatusMessage type="success">
                  Ties out: all {recon.checks.length} checks match the posted invoices.
                </StatusMessage>
              )}
              {report.flags.map((flag) => (
                <StatusMessage key={flag}>{flag}</StatusMessage>
              ))}
            </div>
            <p className="report-note">{report.notes[0]}</p>

            <div className="table-scroll">
              <table className="report-table report-table-wide">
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
                  <tr className="cell-strong">
                    <td>Gross Total ({report.gross_total.invoice_count} invoices)</td>
                    <TotalsCells totals={report.gross_total} />
                  </tr>
                  <tr>
                    <td>Credit notes issued in period ({report.credit_notes.total.note_count})</td>
                    <TotalsCells totals={report.credit_notes.total} />
                  </tr>
                  <tr className="cell-strong">
                    <td>Net Total (after credit notes)</td>
                    <TotalsCells totals={report.net_total} />
                  </tr>
                </tbody>
              </table>
            </div>

            <div>
              <h2 className="report-section-title">HSN Summary (sales, Table 12)</h2>
              <div className="table-scroll">
                <table className="report-table report-table-wide" aria-label="HSN Summary">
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
                      <tr><td colSpan={11}><EmptyState icon="file" title="No posted sales in this period." /></td></tr>
                    )}
                    {hsnRows.map((entry) => (
                      <tr key={`${entry.bucket}-${entry.hsn}-${entry.uqc}-${entry.rate}`}>
                        <td>{entry.bucket}</td>
                        <td className={entry.hsn_blank ? 'cell-danger' : undefined}>{entry.hsn || 'BLANK HSN'}</td>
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
            </div>

            {report.blank_hsn.products.length > 0 && (
              <div>
                <h2 className="report-section-title">Products with no HSN code ({report.blank_hsn.line_count} lines)</h2>
                <div className="table-scroll">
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
              </div>
            )}

            {recon && (
              <details>
                <summary>Reconciliation checks ({recon.checks.filter((check) => check.ok).length}/{recon.checks.length} tie)</summary>
                <div className="table-scroll">
                  <table className="report-table" aria-label="Reconciliation checks">
                    <thead><tr><th>Check</th><th className="numeric">Expected</th><th className="numeric">Report</th><th>Result</th></tr></thead>
                    <tbody>
                      {recon.checks.map((check) => (
                        <tr key={check.check}>
                          <td>{check.check}</td>
                          <td className="numeric">{String(check.expected)}</td>
                          <td className="numeric">{String(check.actual)}</td>
                          <td><StatusBadge status={check.ok ? 'PAID' : 'OVERDUE'} label={check.ok ? 'Ties' : 'Does not tie'} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
