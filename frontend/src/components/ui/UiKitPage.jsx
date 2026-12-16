import { useState } from 'react'
import { useToast } from '../Toast'
import { useConfirm } from '../../hooks/useConfirm'
import { EmptyState, Field, Icon, ICON_NAMES, PageHeader, Pagination, Spinner, StatusBadge } from './index'

const SWATCHES = [
  'color-primary', 'color-primary-hover', 'color-primary-soft', 'color-accent', 'color-on-accent', 'color-sidebar',
  'color-text', 'color-text-muted', 'color-border', 'color-bg', 'color-surface', 'color-surface-alt',
  'status-success-text', 'status-success-bg', 'status-warning-text', 'status-warning-bg',
  'status-danger-text', 'status-danger-bg', 'status-info-text', 'status-info-bg',
  'status-neutral-text', 'status-neutral-bg', 'color-danger',
]
const STATUSES = ['POSTED', 'PAID', 'ACTIVE', 'COMPLETED', 'PARTIAL', 'LOW_STOCK', 'PENDING', 'UNPAID', 'OVERDUE', 'OUT_OF_STOCK', 'CANCELLED', 'DRAFT', 'INACTIVE', 'ARCHIVED', 'IN_TRANSIT', 'SOMETHING_ELSE']
const VARIANTS = ['primary', 'secondary', 'ghost', 'danger', 'link']

const section = { marginBottom: 'var(--sp-7)' }
const row = { display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-3)', alignItems: 'center', marginTop: 'var(--sp-3)' }

export default function UiKitPage() {
  const toast = useToast()
  const confirm = useConfirm()
  const [page, setPage] = useState(2)
  const [answer, setAnswer] = useState('')

  return (
    <main className="main-content" style={{ height: 'auto' }}>
      <div className="page-section">
        <PageHeader title="UI kit" subtitle="Development-only gallery of the StockBill design system." actions={<button type="button" className="btn btn-primary"><Icon name="plus" /> New item</button>} />

        <section style={section} aria-labelledby="kit-palette">
          <h2 id="kit-palette">Palette</h2>
          <div style={row}>
            {SWATCHES.map((name) => (
              <div key={name} style={{ width: 130 }}>
                <div style={{ height: 40, background: `var(--${name})`, border: '1px solid var(--color-border)', borderRadius: 'var(--r-sm)' }} />
                <small>--{name}</small>
              </div>
            ))}
          </div>
        </section>

        <section style={section} aria-labelledby="kit-buttons">
          <h2 id="kit-buttons">Buttons</h2>
          {['', 'btn-sm'].map((size) => (
            <div key={size || 'md'} style={row}>
              {VARIANTS.map((v) => <button key={v} type="button" className={`btn btn-${v} ${size}`.trim()}>{v}</button>)}
              {VARIANTS.map((v) => <button key={`d-${v}`} type="button" className={`btn btn-${v} ${size}`.trim()} disabled>{v} disabled</button>)}
              {VARIANTS.map((v) => <button key={`b-${v}`} type="button" className={`btn btn-${v} ${size}`.trim()} aria-busy="true">{v} busy</button>)}
            </div>
          ))}
          <div style={row}>
            <button type="button" className="btn btn-secondary"><Icon name="download" /> Export</button>
            <button type="button" className="btn btn-ghost"><Icon name="print" /> Print</button>
            <button type="button" className="btn btn-danger"><Icon name="trash" /> Delete</button>
          </div>
          <div style={row} aria-label="Icons">{ICON_NAMES.map((n) => <span key={n} title={n}><Icon name={n} size={20} /></span>)}</div>
        </section>

        <section style={section} aria-labelledby="kit-fields">
          <h2 id="kit-fields">Fields</h2>
          <div className="form-grid">
            <Field label="Name" hint="As printed on invoices"><input placeholder="Shop name" /></Field>
            <Field label="GSTIN" required hint="15 characters"><input placeholder="22AAAAA0000A1Z5" /></Field>
            <Field label="Phone" required error="Enter a valid 10-digit mobile number"><input defaultValue="123" /></Field>
            <Field label="State"><select defaultValue=""><option value="">Select state</option><option>Maharashtra</option></select></Field>
          </div>
        </section>

        <section style={section} aria-labelledby="kit-status">
          <h2 id="kit-status">Status badges</h2>
          <div style={row}>{STATUSES.map((s) => <StatusBadge key={s} status={s} />)}</div>
        </section>

        <section style={section} aria-labelledby="kit-table">
          <h2 id="kit-table">Table, pagination, empty, spinner</h2>
          <div className="table-frame">
            <div className="table-meta"><span>3 ROWS</span><span className="table-note">Sample</span></div>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Invoice</th><th>Customer</th><th>Status</th><th>Total</th></tr></thead>
                <tbody>
                  <tr><td><strong>INV-0001</strong></td><td>Asha Traders</td><td><StatusBadge status="PAID" /></td><td>₹1,200.00</td></tr>
                  <tr><td><strong>INV-0002</strong></td><td>Ravi Stores</td><td><StatusBadge status="PARTIAL" /></td><td>₹3,450.00</td></tr>
                  <tr><td><strong>INV-0003</strong></td><td>Walk-in</td><td><StatusBadge status="CANCELLED" /></td><td>₹90.00</td></tr>
                </tbody>
              </table>
            </div>
            <Pagination page={page} count={109} pageSize={25} onPageChange={setPage} />
          </div>
          <div className="table-frame" style={{ marginTop: 'var(--sp-4)' }}>
            <EmptyState icon="box" title="No products yet" body="Add your first product to start billing." action={<button type="button" className="btn btn-primary btn-sm"><Icon name="plus" /> Add product</button>} />
          </div>
          <div style={row}><Spinner label="Loading invoices" /></div>
        </section>

        <section style={section} aria-labelledby="kit-feedback">
          <h2 id="kit-feedback">Feedback</h2>
          <div style={row}>
            <button type="button" className="btn btn-secondary" onClick={() => toast.success('Invoice saved.')}>Success toast</button>
            <button type="button" className="btn btn-secondary" onClick={() => toast.error('Could not save the invoice.')}>Error toast</button>
            <button type="button" className="btn btn-danger" onClick={async () => setAnswer(String(await confirm({ title: 'Delete invoice?', body: 'This cannot be undone.', tone: 'danger', confirmLabel: 'Delete' })))}>Confirm dialog</button>
            <span role="status">{answer && `Result: ${answer}`}</span>
          </div>
        </section>
      </div>
    </main>
  )
}
