import { isOut, trimQty, withUnit, roughQty } from './format'

export function DaysLeft({ row }) {
  if (isOut(row)) return <span className="reorder-out">Out</span>
  return row.days_of_cover == null ? '—' : Number(row.days_of_cover).toLocaleString('en-IN')
}

export function LeadTime({ row }) {
  const days = Number(row.lead_time_days).toLocaleString('en-IN')
  if (row.lead_time_source === 'purchase_history') return <>{days} <span className="reorder-badge">est.</span></>
  return <>{days} <span className="reorder-muted">default</span></>
}

export default function ReorderTable({ rows }) {
  return <div className="table-scroll reorder-table-wrap"><table className="ledger-table reorder-table">
    <caption className="sr-only">Products to reorder</caption>
    <thead><tr>
      <th>Product</th><th>Supplier</th><th className="num">On hand</th><th className="num">Sells per day</th>
      <th className="num">Days left</th><th className="num">Days between restocks</th>
      <th className="num">Reorder at</th><th className="num">Suggested order</th><th className="num">Stockouts</th>
    </tr></thead>
    <tbody>{rows.map((r) => <tr key={r.product.id}>
      <td>{r.product.name}{r.product.category && <div className="reorder-muted">{r.product.category}</div>}</td>
      <td>{r.supplier?.name || '—'}</td>
      <td className="num">{withUnit(r.on_hand, r.product.unit)}</td>
      <td className="num">{trimQty(r.avg_daily_sales)}</td>
      <td className="num"><DaysLeft row={r} /></td>
      <td className="num"><LeadTime row={r} /></td>
      <td className="num">{roughQty(r.reorder_point)}</td>
      <td className="num reorder-suggest">{withUnit(r.suggested_qty, r.product.unit)}</td>
      <td className="num">{Number(r.stockouts || 0).toLocaleString('en-IN')}</td>
    </tr>)}</tbody>
  </table></div>
}
