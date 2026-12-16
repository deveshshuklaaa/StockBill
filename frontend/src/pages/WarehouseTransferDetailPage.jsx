import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchTransfer } from '../api/transfers'
import StatusMessage from '../components/StatusMessage'
import { Icon, Spinner, StatusBadge } from '../components/ui'
import { formatQuantityWithUnit } from '../utils/format'

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export default function WarehouseTransferDetailPage() {
  const { id } = useParams()
  const [transfer, setTransfer] = useState(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    setBusy(true)
    setError('')
    fetchTransfer(id)
      .then(setTransfer)
      .catch((err) => setError(apiErrorMessage(err)))
      .finally(() => setBusy(false))
  }, [id])

  if (busy) {
    return (
      <section className="page-section">
        <div className="loading-state"><Spinner label="Loading warehouse transfer..." /></div>
      </section>
    )
  }

  if (error || !transfer) {
    return (
      <section className="page-section">
        <StatusMessage>{error || 'Warehouse transfer not found.'}</StatusMessage>
        <Link className="btn btn-secondary" to="/inventory/transfers"><Icon name="arrow-left" size={16} /> Back to transfers</Link>
      </section>
    )
  }

  const lines = transfer.line_items || []
  const totalPieces = lines.reduce((sum, line) => sum + Number(line.base_quantity || 0), 0)

  return (
    <section className="page-section invoice-detail-page">
      <header className="detail-toolbar">
        <Link className="btn btn-ghost" to="/inventory/transfers"><Icon name="arrow-left" size={16} /> Warehouse transfers</Link>
      </header>

      <div className="print-sheet">
        <div className="invoice-detail-head">
          <div>
            <p className="eyebrow">Warehouse transfer</p>
            <h1>{transfer.transfer_number}</h1>
            <p>
              {transfer.effective_date} · recorded {new Date(transfer.created_at).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="detail-status">
            <StatusBadge status="COMPLETED" />
            <strong>{transfer.reason}</strong>
          </div>
        </div>

        <div className="detail-parties">
          <div>
            <span>From</span>
            <strong>{transfer.source_warehouse_name}</strong>
            <span>{transfer.source_warehouse_code}</span>
          </div>
          <div>
            <span>To</span>
            <strong>{transfer.destination_warehouse_name}</strong>
            <span>{transfer.destination_warehouse_code}</span>
          </div>
          <div>
            <span>Recorded by</span>
            <strong>{transfer.created_by_username || 'System'}</strong>
            <span>{transfer.note ? `Note: ${transfer.note}` : 'No note'}</span>
          </div>
        </div>

        <table className="detail-table" aria-label="Transferred products">
          <thead>
            <tr>
              <th>Item</th>
              <th>Qty</th>
              <th>Base qty</th>
              <th>Cost/pc</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.id}>
                <td>
                  <strong>{line.product_name}</strong>
                  {line.product_sku && <small>{line.product_sku}</small>}
                </td>
                <td>
                  {line.unit === 'master box'
                    ? `${Number(line.quantity)} M.Box (×${Number(line.conversion_factor)})`
                    : `${Number(line.quantity)} pcs`}
                </td>
                <td>{formatQuantityWithUnit(line.base_quantity, 'piece')}</td>
                <td>{money(line.unit_cost_snapshot)}</td>
                <td>
                  <strong>{money(line.transfer_value)}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="detail-total">
          <span>
            {lines.length} product{lines.length === 1 ? '' : 's'} · {formatQuantityWithUnit(totalPieces, 'piece')}
          </span>
          <strong>{money(transfer.transfer_value)}</strong>
        </div>

        <p className="inline-note stock-ledger-note">
          Stock ledger: {lines.length} × WAREHOUSE_TRANSFER_OUT from {transfer.source_warehouse_name} and{' '}
          {lines.length} × WAREHOUSE_TRANSFER_IN to {transfer.destination_warehouse_name}, at each product&apos;s
          average cost. Company stock and value are unchanged. This record is append-only; correct it with another
          transfer or an adjustment.
        </p>
      </div>
    </section>
  )
}
