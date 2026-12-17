import { Link } from 'react-router-dom'
import { BuyingLessBadge, riskReasonText } from '../SegmentBadge'
import { money } from '../SalesTrendChart'
import { formatDate } from '../ledger/format'
import { daysAgo } from './helpers'

export default function AtRiskList({ rows }) {
  return <div className="table-scroll"><table className="ledger-table customers-table">
    <caption className="sr-only">Customers buying less than usual</caption>
    <thead><tr>
      <th>Customer</th><th>Status</th><th>Last purchase</th><th>What changed</th><th className="num">Usual spend per week</th>
    </tr></thead>
    <tbody>{rows.map((r) => <tr key={r.customer.id}>
      <td><Link to={`/customers/${r.customer.id}`}>{r.customer.name}</Link></td>
      <td><BuyingLessBadge /></td>
      <td>{formatDate(r.last_purchase)} <span className="customers-muted">({daysAgo(r.days_since_last)})</span></td>
      <td><ul className="customers-reasons">
        {riskReasonText(r, money).map((t) => <li key={t}>{t}</li>)}
      </ul></td>
      <td className="num">{r.baseline ? money(r.baseline.value_per_week) : '—'}</td>
    </tr>)}</tbody>
  </table></div>
}
