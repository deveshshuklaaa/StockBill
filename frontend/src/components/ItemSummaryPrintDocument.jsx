import StockBillLogo from './StockBillLogo'
import { formatQuantityWithUnit, formatStockWithBoxes } from '../utils/format'

/**
 * Dedicated print-only document component for Item-wise Invoice Summary.
 *
 * Rules:
 * - Hidden on screen via `.printable-summary { display: none !important; }`.
 * - Rendered full-height, full-width under `@media print` with zero scrollbars or overflow clipping.
 * - Table header repeats across page breaks via `display: table-header-group`.
 * - Table rows avoid breaking across pages via `break-inside: avoid`.
 * - Renders all rows sequentially from the authoritative summary response.
 */
export default function ItemSummaryPrintDocument({
  items = [],
  invoiceNumbers = [],
  invoiceCount = 0,
  totalBaseQty = '0',
  generatedAt = '',
  businessName = '',
}) {
  const displayInvoices = invoiceNumbers.length > 0
    ? invoiceNumbers.join(', ')
    : `${invoiceCount} invoices`

  return (
    <div
      className="printable-summary"
      data-testid="item-summary-print-doc"
      aria-hidden="true"
    >
      {/* Print Document Header */}
      <header className="item-summary-print-header">
        <div className="print-head-row">
          <div>
            <h1 className="print-company-title">{businessName}</h1>
            <h2 className="print-report-title">ITEM-WISE SUMMARY</h2>
          </div>
          <div className="print-head-meta">
            <div><strong>Generated:</strong> {generatedAt || new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</div>
            <div><strong>Invoices:</strong> {invoiceCount} selected</div>
          </div>
        </div>

        {/* Invoices metadata & authoritative aggregation note */}
        <div className="print-meta-box">
          <div className="print-meta-line">
            <span className="print-meta-label">Selected Invoices: </span>
            <span className="print-meta-value">{displayInvoices}</span>
          </div>
          <p className="print-meta-note">
            Authoritative aggregation across all selected posted invoices. Quantities reflect base inventory units.
          </p>
        </div>
      </header>

      {/* Main Aggregated Table */}
      <table className="print-table">
        <thead>
          <tr>
            <th className="print-col-index">#</th>
            <th className="print-col-name">Product Name</th>
            <th className="print-col-mrp">MRP</th>
            <th className="print-col-qty">Total Quantity</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => {
            const mrpFormatted = item.mrp != null ? `₹${Number(item.mrp).toFixed(2)}` : '—'
            const totalQtyFormatted = formatStockWithBoxes(item.total_base_quantity, item)

            return (
              <tr key={item.product_id || idx}>
                <td className="print-col-index print-index">{idx + 1}</td>
                <td className="print-col-name"><strong>{item.product_name}</strong></td>
                <td className="print-col-mrp">{mrpFormatted}</td>
                <td className="print-col-qty"><strong>{totalQtyFormatted}</strong></td>
              </tr>
            )
          })}
        </tbody>
      </table>

      {/* Summary Totals & Signature Line */}
      <footer className="item-summary-print-footer">
        <div className="print-foot-row">
          <div>
            <div className="print-foot-line">
              <span>Total Products: </span>
              <strong>{items.length}</strong>
            </div>
            <div className="print-foot-total">
              <span>Total Base Quantity: </span>
              <strong>{formatQuantityWithUnit(totalBaseQty, 'piece')}</strong>
            </div>
          </div>

          <div className="print-signature">
            <div className="print-signature-line" />
            <span>Verified By / Signature</span>
          </div>
        </div>
        <div className="print-brand">
          <span>Generated with</span>
          <StockBillLogo iconSize={16} textSize={12} />
        </div>
      </footer>
    </div>
  )
}
