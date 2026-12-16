import { useEffect, useState } from 'react'
import { apiForbiddenMessage } from '../../api/client'
import { fetchTaxReport } from '../../api/reports'
import StatusMessage from '../../components/StatusMessage'
import ReportFilters, { MetricCard, ReportSummary, useReportRange, startOfMonth, today } from '../../components/ReportsShared'
import { PageHeader } from '../../components/ui'

function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// Output tax from POSTED invoice line snapshots; input tax from POSTED
// purchase line snapshots. Internal summary — not a GST return.
export default function TaxReportPage() {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const { fromInput, toInput, setFromInput, setToInput, range, apply } = useReportRange({ initialFrom: startOfMonth(), initialTo: today() })

  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    fetchTaxReport({ from: range.from, to: range.to })
      .then((data) => { if (!cancelled) setReport(data) })
      .catch((err) => { if (!cancelled) setError(apiForbiddenMessage(err, 'view the tax summary', 'loading tax summary')) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [range])

  return <section className="page-section">
    <PageHeader eyebrow="Reports / tax" title="GST Summary" subtitle="Historical tax snapshots from posted invoices (output) and purchases (input). Internal summary — not a government GST return." />
    <StatusMessage>{error}</StatusMessage>

    <ReportFilters from={fromInput} to={toInput} onFrom={setFromInput} onTo={setToInput} onApply={apply} />

    <div className="table-frame">
      <ReportSummary busy={busy}>{`${range.from} → ${range.to}`}</ReportSummary>

      {report && <div className="metric-grid">
        <MetricCard label="Output tax (sales)" value={money(report.output_tax.total)} />
        <MetricCard label="Input tax (purchases)" value={money(report.input_tax.total)} />
        <MetricCard label="Net tax" value={money(report.net_tax)} hint="Output − input" />
      </div>}

      {report && <div className="table-scroll"><table>
        <thead><tr><th>Component</th><th className="num">Taxable value</th><th className="num">CGST</th><th className="num">SGST</th><th className="num">IGST</th><th className="num">Total</th></tr></thead>
        <tbody>
          <tr>
            <td><strong>OUTPUT — sales</strong></td>
            <td className="num">{money(report.output_tax.taxable_sales)}</td>
            <td className="num">{money(report.output_tax.cgst)}</td>
            <td className="num">{money(report.output_tax.sgst)}</td>
            <td className="num">{money(report.output_tax.igst)}</td>
            <td className="num"><strong>{money(report.output_tax.total)}</strong></td>
          </tr>
          <tr>
            <td><strong>INPUT — purchases</strong></td>
            <td className="num">{money(report.input_tax.taxable_purchases)}</td>
            <td className="num">{money(report.input_tax.cgst)}</td>
            <td className="num">{money(report.input_tax.sgst)}</td>
            <td className="num">{money(report.input_tax.igst)}</td>
            <td className="num"><strong>{money(report.input_tax.total)}</strong></td>
          </tr>
        </tbody>
      </table></div>}
    </div>
  </section>
}
