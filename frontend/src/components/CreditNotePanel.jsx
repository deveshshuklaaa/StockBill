import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../api/client'
import { useToast } from './Toast'
import { Field, Icon } from './ui'
import { createCreditNote } from '../api/invoices'
import { fetchWarehouses } from '../api/warehouses'
import { formatQuantityWithUnit } from '../utils/format'

// Warehouses returned goods may go to, besides the default Main (empty
// selection). Non-sellable ones (Damaged / Quarantine) are offered here on
// purpose: that is where damaged route returns are held for the supplier.
function returnDestinationOptions(warehouses) {
  return (warehouses || []).filter(
    (w) => w.is_active !== false && String(w.code || '').toUpperCase() !== 'MAIN'
  )
}

/**
 * Minimal sales-return (credit note) form for a POSTED invoice.
 * Quantities are in base units (pieces); the server checks they do not
 * exceed what is still un-returned on each line.
 */
export default function CreditNotePanel({ invoice, onCreated, onClose }) {
  const [warehouses, setWarehouses] = useState([])
  const [destination, setDestination] = useState('')
  const [reason, setReason] = useState('')
  const [quantities, setQuantities] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const toast = useToast()
  // Blocking errors: prominent toast first, inline message kept as a fallback.
  function showError(message) { setError(message); toast.error(message) }

  useEffect(() => {
    let active = true
    Promise.resolve()
      .then(() => fetchWarehouses({ is_active: 'true' }))
      .then((list) => { if (active) setWarehouses(Array.isArray(list) ? list : []) })
      .catch(() => { if (active) setWarehouses([]) })
    return () => { active = false }
  }, [])

  const options = returnDestinationOptions(warehouses)

  async function submit() {
    const lineItems = (invoice.line_items || [])
      .filter((line) => Number(quantities[line.id] || 0) > 0)
      .map((line) => ({ invoice_line_item: line.id, product: line.product, quantity: Number(quantities[line.id]) }))
    const tooMany = (invoice.line_items || []).find((line) => Number(quantities[line.id] || 0) > Number(line.base_quantity))
    if (tooMany) { showError(`Return quantity for ${tooMany.product_name} cannot exceed the billed quantity.`); return }
    if (!lineItems.length) { showError('Enter a return quantity on at least one line.'); return }
    setBusy(true)
    setError('')
    try {
      const payload = { original_invoice: invoice.id, reason: reason.trim(), line_items: lineItems }
      if (destination) payload.destination_warehouse = Number(destination)
      const note = await createCreditNote(payload)
      onCreated?.(note)
    } catch (err) {
      showError(apiErrorMessage(err, { action: 'creating credit note' }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="record-form">
      <div className="form-heading"><div><p className="eyebrow">Sales return</p><h2>Issue credit note</h2></div></div>
      {error && <p className="field-help text-danger" role="alert">{error}</p>}
      <div className="table-scroll mb-4">
        <table className="data-table">
          <thead><tr><th>Item</th><th>Billed</th><th>Return qty (pieces)</th></tr></thead>
          <tbody>
            {(invoice.line_items || []).map((line) => (
              <tr key={line.id}>
                <td>{line.product_name}</td>
                <td>{formatQuantityWithUnit(line.base_quantity, line.base_unit_snapshot || 'piece')}</td>
                <td>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    max={line.base_quantity}
                    placeholder="0"
                    className="credit-qty-input"
                    aria-label={`Return quantity for ${line.product_name}`}
                    value={quantities[line.id] ?? ''}
                    onChange={(e) => setQuantities((q) => ({ ...q, [line.id]: e.target.value }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="form-grid form-grid-2">
        <Field label="Returned stock goes to">
          <select value={destination} onChange={(e) => setDestination(e.target.value)} aria-label="Return destination warehouse">
            <option value="">Main (default)</option>
            {options.map((w) => (
              <option key={w.id} value={String(w.id)}>
                {w.name} ({w.code}){w.is_sellable === false ? ' — not sellable' : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Reason">
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Route 1 damaged pile" aria-label="Credit note reason" />
        </Field>
      </div>
      <p className="field-help">Damaged goods: choose the Damaged / Quarantine warehouse. They are held there for 1:1 supplier replacement and are not counted as sellable stock.</p>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
        <button type="button" className="btn btn-primary" onClick={submit} disabled={busy} aria-busy={busy || undefined}><Icon name="check" /> {busy ? 'Saving...' : 'Create credit note'}</button>
      </div>
    </div>
  )
}
