import { useEffect, useRef, useState } from 'react'
import { apiErrorMessage } from '../api/client'
import { fetchAuditLogs } from '../api/settings'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Field, PageHeader, Pagination, Spinner } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { usePagedList } from '../hooks/usePagedList'

const PAGE_SIZE = 25

export default function AuditLogsPage() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const [searchInput, setSearchInput] = useState('')
  const [entityTypeFilter, setEntityTypeFilter] = useState('')
  const [actionInput, setActionInput] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)
  const actionFilter = useDebouncedValue(actionInput.trim(), 300)
  const setPageRef = useRef(null)

  // Friendly error text, and a page past the end (after the filters shrink
  // the result set) falls back to page 1.
  const load = ({ page, ...filters }) => fetchAuditLogs({ page, ...filters }).catch((err) => {
    if (err?.response?.status === 404 && page > 1) {
      setPageRef.current?.(1)
      return fetchAuditLogs({ page: 1, ...filters })
    }
    throw new Error(apiErrorMessage(err))
  })

  const { rows: logs, count, page, setPage, loading, error } = usePagedList(load, {
    search, entity_type: entityTypeFilter, action: actionFilter,
  })
  useEffect(() => { setPageRef.current = setPage })

  if (!isAdmin) {
    return <section className="page-section">
      <StatusMessage>You do not have permission to view audit logs.</StatusMessage>
    </section>
  }

  const filtersActive = Boolean(search || entityTypeFilter || actionFilter)

  return <section className="page-section">
    <PageHeader eyebrow="Administration" title="Audit Logs" subtitle="Complete audit trail of all system actions and changes." />
    <StatusMessage>{error}</StatusMessage>

    <div className="table-frame">
      <div className="table-meta">
        {loading ? <Spinner size={14} label="Loading logs..." /> : <span>{`${count} log entr${count === 1 ? 'y' : 'ies'}`}</span>}
      </div>
      <div className="party-filters" role="search" aria-label="Audit log filters">
        <Field label="Search">
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Action, entity, or user"
            aria-label="Search audit logs"
          />
        </Field>
        <Field label="Entity Type">
          <select
            value={entityTypeFilter}
            onChange={(e) => setEntityTypeFilter(e.target.value)}
            aria-label="Filter by entity type"
          >
            <option value="">All</option>
            <option value="Product">Product</option>
            <option value="Category">Category</option>
            <option value="Supplier">Supplier</option>
            <option value="PurchaseInvoice">Purchase Invoice</option>
            <option value="TaxRate">Tax Rate</option>
            <option value="BusinessProfile">Business Profile</option>
          </select>
        </Field>
        <Field label="Action">
          <input
            value={actionInput}
            onChange={(e) => setActionInput(e.target.value)}
            placeholder="e.g. created, updated"
            aria-label="Filter by action"
          />
        </Field>
      </div>
      {loading ? null : logs.length === 0 ? (
        <EmptyState
          icon="file"
          title={filtersActive ? 'No audit logs match your filters.' : 'No audit logs recorded yet.'}
        />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>User</th>
                <th>Action</th>
                <th>Entity Type</th>
                <th>Entity ID</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => (
                <tr key={log.id}>
                  <td>{new Date(log.created_at).toLocaleString('en-IN')}</td>
                  <td><strong>{log.username || '-'}</strong></td>
                  <td><span className="type-chip">{log.action}</span></td>
                  <td>{log.entity_type}</td>
                  <td><code>{log.entity_id}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} count={count} pageSize={PAGE_SIZE} onPageChange={setPage} />
    </div>
  </section>
}
