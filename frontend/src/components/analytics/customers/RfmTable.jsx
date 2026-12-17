import { Link } from 'react-router-dom'
import SegmentBadge from '../SegmentBadge'
import { money } from '../SalesTrendChart'
import { formatDate } from '../ledger/format'
import { daysAgo } from './helpers'

const SCORE_HELP = 'R = how recently they bought, F = how often, M = how much. 5 is best, 1 is lowest.'

export default function RfmTable({ rows }) {
  return <div className="table-scroll"><table className="ledger-table customers-table">
    <caption className="sr-only">Customers with their segment and purchase scores</caption>
    <thead><tr>
      <th>Customer</th><th>Segment</th><th>Last purchase</th>
      <th className="num">Orders</th><th className="num">Value</th>
      <th title={SCORE_HELP}>Scores</th>
    </tr></thead>
    <tbody>{rows.map((r) => <tr key={r.customer.id}>
      <td><Link to={`/customers/${r.customer.id}`}>{r.customer.name}</Link></td>
      <td><SegmentBadge segment={r.segment} /></td>
      <td>{formatDate(r.last_purchase)} <span className="customers-muted">({daysAgo(r.recency_days)})</span></td>
      <td className="num">{r.frequency}</td>
      <td className="num">{money(r.monetary)}</td>
      <td title={SCORE_HELP}>{`R ${r.r} · F ${r.f} · M ${r.m}`}</td>
    </tr>)}</tbody>
  </table></div>
}
