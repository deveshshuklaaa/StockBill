import { money } from '../SalesTrendChart'
import { formatDate, formatQty } from './format'

export default function DeadStockTable({ rows }) {
  return <div className="table-scroll"><table className="ledger-table">
    <caption className="sr-only">Products with no recent sales</caption>
    <thead><tr>
      <th>Product</th><th>Category</th><th className="num">Qty on hand</th><th className="num">Stock value</th>
      <th>Last sold</th><th className="num">Days since sale</th><th>Stocked since</th>
    </tr></thead>
    <tbody>{rows.map((r) => <tr key={r.product.id}>
      <td>{r.product.name}</td>
      <td>{r.product.category || '—'}</td>
      <td className="num">{formatQty(r.qty_on_hand)}</td>
      <td className="num">{money(r.stock_value)}</td>
      <td>{r.last_sold ? formatDate(r.last_sold) : 'Never'}</td>
      <td className="num">{r.days_since_sale == null ? '—' : r.days_since_sale.toLocaleString('en-IN')}</td>
      <td>{formatDate(r.stocked_since)}</td>
    </tr>)}</tbody>
  </table></div>
}
