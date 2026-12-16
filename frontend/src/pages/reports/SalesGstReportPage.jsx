import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { exportSalesGstReportXlsx, fetchSalesGstReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import StockBillLogo from '../../components/StockBillLogo'
import { DateRangeFields, ReportEmpty, ReportSummary, startOfMonth, today } from '../../components/ReportsShared'
import { dateRangeErrors } from '../../utils/validators'
import { useToast } from '../../components/Toast'
import { Icon, PageHeader } from '../../components/ui'

function formatCurrency(val) {
  return Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

function formatDateDisplay(isoStr) {
  if (!isoStr) return ''
  const parts = isoStr.split('-')
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`
  }
  return isoStr
}

const invoiceLabel = (count) => (count === 1 ? 'Invoice' : 'Invoices')
const signed = (value) => (Number(value) > 0 ? `+${formatCurrency(value)}` : formatCurrency(value))

// Column headings, shared by the screen table and the print sheet.
const COLUMNS = [
  'DATE', 'BILL NO.', 'PARTY NAME', 'GSTIN', 'HSN', 'BILL AMT.', 'TAXABLE', 'TAX',
  'SGST', 'CGST', 'IGST', 'TOTAL GST', 'SUR.', 'TAX FREE', 'EXEMPTED', 'R.OFF',
]
const MUTED_COLUMNS = new Set(['SUR.', 'TAX FREE', 'EXEMPTED'])

export default function SalesGstReportPage() {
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
    fetchSalesGstReport({ from: range.from, to: range.to })
      .then((data) => {
        if (!cancelled) setReport(data)
      })
      .catch((err) => {
        if (!cancelled) setError(apiErrorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [range])

  // The report refreshes as soon as the range is valid.
  function handleFromChange(val) {
    setFromInput(val)
    if (Object.keys(dateRangeErrors(val, toInput)).length === 0) setRange({ from: val, to: toInput })
  }

  function handleToChange(val) {
    setToInput(val)
    if (Object.keys(dateRangeErrors(fromInput, val)).length === 0) setRange({ from: fromInput, to: val })
  }

  async function handleExportExcel() {
    if (!report || !report.rows || report.rows.length === 0) return
    try {
      setExporting(true)
      await exportSalesGstReportXlsx({
        from: report.from || range.from,
        to: report.to || range.to,
      })
      toast.success('Sales GST report downloaded.')
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  function handlePrint() {
    window.print()
  }

  const hasData = Boolean(report && report.rows && report.rows.length > 0)
  const totals = report?.totals || {}
  const sellerName = report?.seller?.business_name || ''
  const fromDisplay = formatDateDisplay(range.from)
  const toDisplay = formatDateDisplay(range.to)
  const totalLabel = `TOTAL (${totals.invoice_count} ${invoiceLabel(totals.invoice_count)})`

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Reports / sales"
        title="Sales GST Report"
        subtitle="Invoice-level Sales Book with GST taxable, tax, and round-off breakdown for POSTED sales."
        actions={<>
          <button type="button" className="btn btn-secondary" onClick={handleExportExcel} disabled={!hasData || exporting} aria-busy={exporting || undefined} aria-label="Export Excel">
            <Icon name="download" size={16} /> {exporting ? 'Exporting...' : 'Export Excel'}
          </button>
          <button type="button" className="btn btn-primary" onClick={handlePrint} disabled={!hasData} aria-label="Print">
            <Icon name="print" size={16} /> Print
          </button>
        </>}
      />

      <StatusMessage>{error}</StatusMessage>

      <div className="report-filters no-print" role="search" aria-label="Report filters">
        <DateRangeFields from={fromInput} to={toInput} onFrom={handleFromChange} onTo={handleToChange} fromLabel="From Date" toLabel="To Date" />
      </div>

      <div className="table-frame no-print">
        <ReportSummary busy={busy}>{`${range.from} → ${range.to}`}</ReportSummary>

        {!busy && report && report.rows.length === 0 && (
          <ReportEmpty>No posted sales invoices found for the selected period.</ReportEmpty>
        )}

        {!busy && hasData && (
          <div className="table-scroll sales-gst-scroll">
            <table className="report-table sales-gst-table">
              <thead>
                <tr>
                  {COLUMNS.map((label, index) => (
                    <th key={label} className={index < 5 ? undefined : `numeric${MUTED_COLUMNS.has(label) ? ' muted' : ''}`}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row) => (
                  <tr key={row.bill_no}>
                    <td>{row.date}</td>
                    <td className="cell-strong">{row.bill_no}</td>
                    <td className="cell-left">{row.party_name}</td>
                    <td className="cell-mono">{row.gstin || '-'}</td>
                    <td>{row.hsn || '-'}</td>
                    <td className="numeric cell-strong">₹{formatCurrency(row.bill_amt)}</td>
                    <td className="numeric">₹{formatCurrency(row.taxable)}</td>
                    <td className="numeric">₹{formatCurrency(row.tax)}</td>
                    <td className="numeric">₹{formatCurrency(row.sgst)}</td>
                    <td className="numeric">₹{formatCurrency(row.cgst)}</td>
                    <td className="numeric">₹{formatCurrency(row.igst)}</td>
                    <td className="numeric cell-strong">₹{formatCurrency(row.total_gst)}</td>
                    <td className="numeric muted">{formatCurrency(row.sur)}</td>
                    <td className="numeric muted">{formatCurrency(row.tax_free)}</td>
                    <td className="numeric muted">{formatCurrency(row.exempted)}</td>
                    <td className={Number(row.r_off) !== 0 ? 'numeric roff-nonzero' : 'numeric roff-zero'}>{signed(row.r_off)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={5} className="cell-left">{totalLabel}</td>
                  <td className="numeric">₹{formatCurrency(totals.bill_amt)}</td>
                  <td className="numeric">₹{formatCurrency(totals.taxable)}</td>
                  <td className="numeric">₹{formatCurrency(totals.tax)}</td>
                  <td className="numeric">₹{formatCurrency(totals.sgst)}</td>
                  <td className="numeric">₹{formatCurrency(totals.cgst)}</td>
                  <td className="numeric">₹{formatCurrency(totals.igst)}</td>
                  <td className="numeric">₹{formatCurrency(totals.total_gst)}</td>
                  <td className="numeric muted">{formatCurrency(totals.sur)}</td>
                  <td className="numeric muted">{formatCurrency(totals.tax_free)}</td>
                  <td className="numeric muted">{formatCurrency(totals.exempted)}</td>
                  <td className="numeric">{signed(totals.r_off)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Dedicated print layout (hidden on screen, shown under @media print; see reports.css) */}
      {hasData && (
        <div className="printable-sales-gst" data-testid="sales-gst-print-doc" aria-hidden="true">
          <header className="print-head">
            <h1>{sellerName}</h1>
            <h2>SALES GST REPORT</h2>
            <div className="print-period">Period: {fromDisplay} to {toDisplay}</div>
          </header>

          <table className="print-table">
            <thead>
              <tr>
                {COLUMNS.map((label) => <th key={label}>{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {report.rows.map((row) => (
                <tr key={row.bill_no}>
                  <td>{row.date}</td>
                  <td>{row.bill_no}</td>
                  <td>{row.party_name}</td>
                  <td>{row.gstin || '-'}</td>
                  <td>{row.hsn || '-'}</td>
                  <td>{Number(row.bill_amt).toFixed(2)}</td>
                  <td>{Number(row.taxable).toFixed(2)}</td>
                  <td>{Number(row.tax).toFixed(2)}</td>
                  <td>{Number(row.sgst).toFixed(2)}</td>
                  <td>{Number(row.cgst).toFixed(2)}</td>
                  <td>{Number(row.igst).toFixed(2)}</td>
                  <td>{Number(row.total_gst).toFixed(2)}</td>
                  <td>{Number(row.sur).toFixed(2)}</td>
                  <td>{Number(row.tax_free).toFixed(2)}</td>
                  <td>{Number(row.exempted).toFixed(2)}</td>
                  <td>{Number(row.r_off).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={5}>{totalLabel}</td>
                <td>{Number(totals.bill_amt || 0).toFixed(2)}</td>
                <td>{Number(totals.taxable || 0).toFixed(2)}</td>
                <td>{Number(totals.tax || 0).toFixed(2)}</td>
                <td>{Number(totals.sgst || 0).toFixed(2)}</td>
                <td>{Number(totals.cgst || 0).toFixed(2)}</td>
                <td>{Number(totals.igst || 0).toFixed(2)}</td>
                <td>{Number(totals.total_gst || 0).toFixed(2)}</td>
                <td>{Number(totals.sur || 0).toFixed(2)}</td>
                <td>{Number(totals.tax_free || 0).toFixed(2)}</td>
                <td>{Number(totals.exempted || 0).toFixed(2)}</td>
                <td>{Number(totals.r_off || 0).toFixed(2)}</td>
              </tr>
            </tfoot>
          </table>
          <footer className="print-footer">
            <span>Generated with StockBill</span>
            <StockBillLogo tone="light" iconSize={14} textSize={11} />
          </footer>
        </div>
      )}
    </section>
  )
}
