import { money } from '../SalesTrendChart'
import { isNegative, pct, qtyText } from './chartUtils'

export default function MarginsTable({ rows, nameLabel }) {
  return <div className="table-scroll"><table className="margin-table">
    <thead><tr>
      <th>{nameLabel}</th>
      <th className="num">Revenue</th><th className="num">COGS</th><th className="num">Margin ₹</th>
      <th className="num">Margin %</th><th className="num">Markup %</th><th className="num">Qty</th>
    </tr></thead>
    <tbody>{rows.map((r) => {
      const neg = isNegative(r.margin)
      return <tr key={`${r.key.id ?? 'none'}-${r.key.name}`} className={neg ? 'loss-row' : undefined}>
        <td className="name" title={r.key.name}>{r.key.name}</td>
        <td className="num">{money(r.revenue)}</td>
        <td className="num">{money(r.cogs)}</td>
        <td className={`num${neg ? ' neg' : ''}`}>{money(r.margin)}{neg && <span className="sr-only"> (loss)</span>}</td>
        <td className={`num${neg ? ' neg' : ''}`}>{pct(r.margin_pct)}</td>
        <td className="num">{pct(r.markup_pct)}</td>
        <td className="num">{qtyText(r.qty)}</td>
      </tr>
    })}</tbody>
  </table></div>
}
