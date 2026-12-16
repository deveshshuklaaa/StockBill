import { useEffect, useRef, useState } from 'react'
import { apiErrorMessage } from '../api/client'
import { exportInvoiceItemSummaryXlsx, fetchInvoiceItemSummary } from '../api/invoices'
import StatusMessage from './StatusMessage'
import { EmptyState, Icon, Spinner } from './ui'
import { useToast } from './Toast'
import ItemSummaryPrintDocument from './ItemSummaryPrintDocument'
import { formatQuantityWithUnit, formatStockWithBoxes } from '../utils/format'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export default function InvoiceItemSummaryModal({ isOpen, onClose, selectedIds = [] }) {
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // Move focus into the dialog on open, close on Escape from anywhere, and
  // hand focus back to whatever opened it on close.
  useEffect(() => {
    if (!isOpen) return undefined
    const returnTo = document.activeElement
    dialogRef.current?.focus()
    const onKey = (event) => { if (event.key === 'Escape') onCloseRef.current?.() }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (returnTo && typeof returnTo.focus === 'function' && document.contains(returnTo)) returnTo.focus()
    }
  }, [isOpen])

  const trapTab = (event) => {
    if (event.key !== 'Tab') return
    const nodes = dialogRef.current?.querySelectorAll(FOCUSABLE)
    if (!nodes?.length) return
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    const active = document.activeElement
    if (event.shiftKey && (active === first || active === dialogRef.current)) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus() }
  }
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [data, setData] = useState(null)
  const [generatedAt, setGeneratedAt] = useState('')
  const toast = useToast()

  useEffect(() => {
    if (!isOpen || selectedIds.length === 0) {
      setData(null)
      setError('')
      setLoading(false)
      setExporting(false)
      return
    }

    let active = true
    setLoading(true)
    setError('')

    fetchInvoiceItemSummary(selectedIds)
      .then((res) => {
        if (!active) return
        setData(res)
        setGeneratedAt(new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }))
      })
      .catch((err) => {
        if (!active) return
        setError(apiErrorMessage(err))
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [isOpen, selectedIds])

  const handleExportExcel = async () => {
    if (exporting || selectedIds.length === 0) return
    setExporting(true)
    setError('')
    try {
      await exportInvoiceItemSummaryXlsx(selectedIds)
      toast.success('Item-wise summary exported.')
    } catch (err) {
      toast.error(apiErrorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  const handlePrint = () => {
    window.print()
  }

  if (!isOpen) return null

  const items = data?.items || []
  const invoiceNumbers = data?.invoice_numbers || data?.selected_invoice_numbers || []
  const invoiceCount = data?.invoice_count ?? data?.selected_invoice_count ?? selectedIds.length
  const totalBaseQty = data?.total_base_quantity ?? '0'

  return (
    <>
      <div
        className="ui-modal-backdrop no-print"
        role="dialog"
        aria-modal="true"
        aria-labelledby="summary-modal-title"
        onKeyDown={trapTab}
      >
        <div className="ui-modal summary-modal" ref={dialogRef} tabIndex={-1}>
          {/* Header */}
          <div className="summary-header-block">
            <div>
              <p className="eyebrow summary-eyebrow">Billing / Report</p>
              <h2 id="summary-modal-title" className="ui-modal-title">Item-wise Summary</h2>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm no-print"
              onClick={onClose}
              aria-label="Close summary modal"
            >
              <Icon name="x" />
            </button>
          </div>

          <StatusMessage>{error}</StatusMessage>

          {loading ? (
            <div className="empty-state summary-state"><Spinner label="Loading item summary..." /></div>
          ) : error ? (
            <div className="summary-state">
              <p className="text-danger">Failed to load summary.</p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setLoading(true)
                  setError('')
                  fetchInvoiceItemSummary(selectedIds)
                    .then((res) => {
                      setData(res)
                      setGeneratedAt(new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }))
                    })
                    .catch((err) => setError(apiErrorMessage(err)))
                    .finally(() => setLoading(false))
                }}
              >
                <Icon name="refresh" /> Retry
              </button>
            </div>
          ) : (
            <>
              {/* Selected invoices metadata */}
              <div className="summary-meta-card">
                <div className="summary-meta-row">
                  <div className="summary-meta-invoices">
                    <span className="text-muted">Selected Invoices: </span>
                    <strong className="selected-invoices-list">
                      {invoiceNumbers.length > 0 ? invoiceNumbers.join(', ') : `${invoiceCount} invoices`}
                    </strong>
                  </div>
                  <div>
                    <span className="text-muted">Generated Date/Time: </span>
                    <strong>{generatedAt || '—'}</strong>
                  </div>
                </div>
                <p className="aggregation-note">
                  Authoritative aggregation across all selected posted invoices. Quantities reflect base inventory units.
                </p>
              </div>

              {items.length === 0 ? (
                <EmptyState icon="box" title="No items found in selected invoices." />
              ) : (
                <div className="table-scroll summary-table-scroll">
                  <table className="print-table">
                    <thead>
                      <tr>
                        <th>Product</th>
                        <th>SKU</th>
                        <th>Variant / Pack</th>
                        <th className="text-right">MRP</th>
                        <th className="text-right">Total Quantity</th>
                        <th className="text-center">Invoice Count</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item) => (
                        <tr key={item.product_id}>
                          <td><strong>{item.product_name}</strong></td>
                          <td className="text-muted">{item.sku || '—'}</td>
                          <td className="text-muted">{item.variant_summary || '—'}</td>
                          <td className="text-right col-nowrap">
                            {item.mrp != null ? `₹${Number(item.mrp).toFixed(2)}` : '—'}
                          </td>
                          <td className="text-right col-nowrap"><strong>{formatStockWithBoxes(item.total_base_quantity, item)}</strong></td>
                          <td className="text-center"><span className="type-chip">{item.invoice_count}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Bottom Totals & Controls */}
              <div className="summary-footer-block">
                <div className="summary-totals">
                  <div>
                    <span className="text-muted">Total Products: </span>
                    <strong>{items.length}</strong>
                  </div>
                  <div>
                    <span className="text-muted">Total Base Quantity: </span>
                    <strong>{formatQuantityWithUnit(totalBaseQty, 'piece')}</strong>
                  </div>
                </div>

                <div className="inline-actions no-print">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={handlePrint}
                    disabled={items.length === 0}
                    aria-label="Print item-wise summary"
                  >
                    <Icon name="print" /> Print
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleExportExcel}
                    disabled={exporting || items.length === 0}
                    aria-busy={exporting || undefined}
                  >
                    <Icon name="download" /> {exporting ? 'Exporting...' : 'Export Excel'}
                  </button>
                  <button type="button" className="btn btn-primary" onClick={onClose}>
                    Close
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {data && (
        <ItemSummaryPrintDocument
          items={items}
          invoiceNumbers={invoiceNumbers}
          invoiceCount={invoiceCount}
          totalBaseQty={totalBaseQty}
          generatedAt={generatedAt}
          businessName={data.business_name || ''}
        />
      )}
    </>
  )
}
