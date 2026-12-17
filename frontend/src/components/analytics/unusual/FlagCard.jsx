import { Link } from 'react-router-dom'
import { StatusBadge } from '../../ui'
import { formatDate } from '../ledger/format'

const TYPE_LABELS = { price: 'Price', quantity: 'Quantity', order_size: 'Bill size' }

export default function FlagCard({ flag }) {
  const label = TYPE_LABELS[flag.type] || flag.type
  const direction = flag.direction === 'low' ? 'lower' : 'higher'
  return <li className="unusual-card">
    <div className="unusual-card-head">
      <StatusBadge status={flag.type === 'price' ? 'PENDING' : flag.type === 'quantity' ? 'IN_TRANSIT' : 'DRAFT'} label={`${label} · ${direction}`} />
      <span className="unusual-score" title="How far outside the typical range, measured in widths of that range. Higher means more unusual.">{`Score ${flag.score}`}</span>
    </div>
    <p className="unusual-reason">{flag.reason}</p>
    <dl className="unusual-meta">
      <div><dt>Invoice</dt><dd><Link to={`/invoices/${flag.invoice.id}`}>{flag.invoice.number}</Link></dd></div>
      <div><dt>Date</dt><dd>{formatDate(flag.invoice.date)}</dd></div>
      <div><dt>Customer</dt><dd>{flag.customer?.name || 'Walk-in'}</dd></div>
      {flag.product && <div><dt>Product</dt><dd>{flag.product.name}</dd></div>}
    </dl>
  </li>
}
