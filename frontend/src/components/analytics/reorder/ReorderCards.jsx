import { DaysLeft, LeadTime } from './ReorderTable'
import { trimQty, withUnit, roughQty } from './format'

export default function ReorderCards({ rows }) {
  return <ul className="reorder-cards" aria-label="Products to reorder">
    {rows.map((r) => <li key={r.product.id} className="reorder-card">
      <div className="reorder-card-head">
        <div>
          <strong>{r.product.name}</strong>
          {r.product.category && <div className="reorder-muted">{r.product.category}</div>}
        </div>
        <div className="reorder-card-key">
          <span className="reorder-card-label">Days left</span>
          <span className="reorder-card-big"><DaysLeft row={r} /></span>
        </div>
        <div className="reorder-card-key">
          <span className="reorder-card-label">Suggested order</span>
          <span className="reorder-card-big reorder-suggest">{withUnit(r.suggested_qty, r.product.unit)}</span>
        </div>
      </div>
      <dl className="reorder-facts">
        <div><dt>Supplier</dt><dd>{r.supplier?.name || '—'}</dd></div>
        <div><dt>On hand</dt><dd>{withUnit(r.on_hand, r.product.unit)}</dd></div>
        <div><dt>Sells per day</dt><dd>{trimQty(r.avg_daily_sales)}</dd></div>
        <div><dt>Days between restocks</dt><dd><LeadTime row={r} /></dd></div>
        <div><dt>Reorder at</dt><dd>{roughQty(r.reorder_point)}</dd></div>
        <div><dt>Stockouts</dt><dd>{Number(r.stockouts || 0).toLocaleString('en-IN')}</dd></div>
      </dl>
    </li>)}
  </ul>
}
