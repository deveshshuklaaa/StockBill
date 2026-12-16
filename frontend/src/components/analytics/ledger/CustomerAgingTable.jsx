import { Link } from 'react-router-dom'
import { StatusBadge } from '../../ui'
import { money } from '../SalesTrendChart'
import { formatDate } from './format'

export default function CustomerAgingTable({ customers }) {
  return <div className="table-scroll"><table className="ledger-table">
    <caption className="sr-only">Outstanding balance per customer by age</caption>
    <thead><tr>
      <th>Customer</th><th className="num">Opening</th><th className="num">0–30</th><th className="num">31–60</th>
      <th className="num">61–90</th><th className="num">90+</th><th className="num">Total</th>
      <th className="num">Overdue</th><th>Oldest open</th>
    </tr></thead>
    <tbody>{customers.map((c) => <tr key={c.id}>
      <td>
        <Link to={`/customers/${c.id}`}>{c.name}</Link>
        {c.over_limit && <> <StatusBadge status="OVERDUE" label="Over limit" /></>}
      </td>
      <td className="num">{money(c.opening)}</td>
      <td className="num">{money(c.b0_30)}</td>
      <td className="num">{money(c.b31_60)}</td>
      <td className={Number(c.b61_90) > 0 ? 'num ledger-warm' : 'num'}>{money(c.b61_90)}</td>
      <td className={Number(c.b90_plus) > 0 ? 'num ledger-hot' : 'num'}>{money(c.b90_plus)}</td>
      <td className="num"><strong>{money(c.total)}</strong></td>
      <td className="num">{c.overdue == null ? '—' : money(c.overdue)}</td>
      <td>{formatDate(c.oldest_open_date)}</td>
    </tr>)}</tbody>
  </table></div>
}
