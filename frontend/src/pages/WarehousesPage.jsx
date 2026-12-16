import { useEffect, useState } from 'react'
import { apiErrorMessage } from '../api/client'
import {
  fetchWarehouseSummary,
  createWarehouse,
  updateWarehouse,
} from '../api/warehouses'
import ProductForm from '../components/ProductForm'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Field, Icon, PageHeader, Spinner, StatusBadge } from '../components/ui'
import { useToast } from '../components/Toast'
import { useAuth } from '../context/AuthContext'
import { useConfirm } from '../hooks/useConfirm'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { mapFieldErrors, focusFirstInvalid } from '../utils/formErrors'
import { formatQuantity } from '../utils/format'
import { required, stateCode, validateForm } from '../utils/validators'


function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

const WAREHOUSE_RULES = {
  name: [required],
  code: [required, (v) => (/^[A-Za-z0-9_-]+$/.test(String(v).trim()) ? null : 'Use letters, digits, hyphen or underscore only')],
  state_code: [stateCode],
}

const emptyWarehouse = {
  name: '',
  code: '',
  address: '',
  state: 'Maharashtra',
  state_code: '27',
  is_active: true,
}

export default function WarehousesPage() {
  const { user } = useAuth()
  const toast = useToast()
  const confirm = useConfirm()
  const isAdmin = user?.role === 'admin'

  const [warehouses, setWarehouses] = useState([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  // Filter state
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)
  const [statusFilter, setStatusFilter] = useState('all') // 'all', 'active', 'inactive'

  // Form state
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState(emptyWarehouse)
  const [saving, setSaving] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})

  async function loadData() {
    setBusy(true)
    setError('')
    try {
      const data = await fetchWarehouseSummary()
      setWarehouses(data)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [])

  function beginCreate() {
    setEditingId(null)
    setForm(emptyWarehouse)
    setFieldErrors({})
    setError('')
    setShowForm(true)
  }

  function beginEdit(w) {
    setEditingId(w.id || w.warehouse)
    setForm({
      name: w.name || '',
      code: w.code || '',
      address: w.address || '',
      state: w.state || '',
      state_code: w.state_code || '',
      is_active: w.is_active !== false,
    })
    setFieldErrors({})
    setError('')
    setShowForm(true)
  }

  function handleFormChange(e) {
    const { name, value, type, checked } = e.target
    setForm((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }))
    if (fieldErrors[name]) {
      setFieldErrors((prev) => {
        const next = { ...prev }
        delete next[name]
        return next
      })
    }
  }

  function checkField(name) {
    const found = validateForm(form, WAREHOUSE_RULES)
    setFieldErrors((prev) => {
      const next = { ...prev }
      if (found[name]) next[name] = found[name]
      else delete next[name]
      return next
    })
  }

  async function handleSave(e) {
    e.preventDefault()
    const formEl = e.currentTarget
    setError('')

    const found = validateForm(form, WAREHOUSE_RULES)
    setFieldErrors(found)
    if (Object.keys(found).length) {
      focusFirstInvalid(formEl)
      return
    }

    setSaving(true)
    const payload = {
      name: form.name.trim(),
      code: form.code.trim().toUpperCase(),
      address: form.address.trim(),
      state: form.state.trim(),
      state_code: form.state_code.trim(),
      is_active: Boolean(form.is_active),
    }

    try {
      if (editingId) {
        await updateWarehouse(editingId, payload)
        toast.success(`Warehouse "${payload.name}" updated successfully.`)
      } else {
        await createWarehouse(payload)
        toast.success(`Warehouse "${payload.name}" created successfully.`)
      }
      setShowForm(false)
      await loadData()
    } catch (err) {
      const { fieldErrors: mapped, nonFieldError } = mapFieldErrors(err)
      if (err?.response?.status === 400 && Object.keys(mapped).length) {
        setFieldErrors(mapped)
        focusFirstInvalid(formEl)
        if (nonFieldError) setError(nonFieldError)
      } else {
        setError(nonFieldError || apiErrorMessage(err))
        toast.error(nonFieldError || apiErrorMessage(err))
      }
    } finally {
      setSaving(false)
    }
  }

  async function toggleStatus(w) {
    const targetId = w.id || w.warehouse

    if (w.is_active) {
      const ok = await confirm({
        title: 'Deactivate Warehouse?',
        body: `Are you sure you want to deactivate ${w.name} (${w.code})? Deactivated warehouses will no longer be selectable for new purchases, sales, or opening stock entries. Historical records and stock history will remain intact.`,
        tone: 'danger',
        confirmLabel: 'Yes, Deactivate',
      })
      if (!ok) return
      try {
        await updateWarehouse(targetId, { is_active: false })
        toast.success(`Warehouse "${w.name}" deactivated successfully.`)
        await loadData()
      } catch (err) {
        toast.error(apiErrorMessage(err))
      }
      return
    }

    // Direct reactivation
    try {
      await updateWarehouse(targetId, { is_active: true })
      toast.success(`Warehouse "${w.name}" activated successfully.`)
      await loadData()
    } catch (err) {
      toast.error(apiErrorMessage(err))
    }
  }

  // Filtered warehouses
  const filteredWarehouses = warehouses.filter((w) => {
    const matchesSearch =
      !search ||
      (w.name && w.name.toLowerCase().includes(search.toLowerCase())) ||
      (w.code && w.code.toLowerCase().includes(search.toLowerCase())) ||
      (w.address && w.address.toLowerCase().includes(search.toLowerCase())) ||
      (w.state && w.state.toLowerCase().includes(search.toLowerCase()))

    if (!matchesSearch) return false

    if (statusFilter === 'active') return w.is_active === true
    if (statusFilter === 'inactive') return w.is_active === false
    return true
  })

  const totalValue = warehouses.reduce((sum, w) => sum + Number(w.total_value || 0), 0)
  const hasFilters = Boolean(search || statusFilter !== 'all')
  const totalProducts = warehouses.reduce((sum, w) => sum + Number(w.product_count || 0), 0)
  const activeCount = warehouses.filter((w) => w.is_active !== false).length

  return (
    <section className="page-section">
      <PageHeader
        eyebrow="Configuration"
        title="Warehouses"
        subtitle="Manage storage facilities, view inventory valuation, and control active status."
        actions={isAdmin && (
          <button type="button" className="btn btn-primary" onClick={beginCreate} id="btn-add-warehouse">
            <Icon name="plus" size={16} /> Add Warehouse
          </button>
        )}
      />

      <StatusMessage>{error}</StatusMessage>

      {/* Summary Cards */}
      {!busy && warehouses.length > 0 && (
        <div className="stock-summary">
          <div className="info-card">
            <div className="info-label">Total Warehouses</div>
            <div className="info-value">
              <strong>{warehouses.length}</strong>
              <span className="stock-meta stock-meta-inline">({activeCount} active)</span>
            </div>
          </div>
          <div className="info-card">
            <div className="info-label">Products in Stock</div>
            <div className="info-value stock-num">
              <strong>{totalProducts}</strong>
            </div>
          </div>
          <div className="info-card">
            <div className="info-label">Total Inventory Value</div>
            <div className="info-value stock-num">
              <strong>{money(totalValue)}</strong>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Form */}
      {showForm && isAdmin && (
        <form className="record-form" onSubmit={handleSave} id="warehouse-form" noValidate>
          <div className="form-heading">
            <div>
              <p className="eyebrow">{editingId ? 'Edit record' : 'New record'}</p>
              <h2>{editingId ? 'Update Warehouse' : 'Add Warehouse'}</h2>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowForm(false)}>
              <Icon name="x" size={14} /> Close
            </button>
          </div>

          <div className="form-grid">
            <Field label="Warehouse Name" required error={fieldErrors.name}>
              <input
                name="name"
                value={form.name}
                onChange={handleFormChange}
                onBlur={() => checkField('name')}
                placeholder="e.g. Bhiwandi Central Depot"
              />
            </Field>

            <Field label="Warehouse Code" required error={fieldErrors.code} hint="Short unique code, e.g. BHW-01">
              <input
                name="code"
                value={form.code}
                onChange={handleFormChange}
                onBlur={() => checkField('code')}
                placeholder="e.g. BHW-01"
              />
            </Field>

            <Field label="State" error={fieldErrors.state}>
              <input
                name="state"
                value={form.state}
                onChange={handleFormChange}
                placeholder="e.g. Maharashtra"
              />
            </Field>

            <Field label="State Code" error={fieldErrors.state_code} hint="2-digit GST state code">
              <input
                name="state_code"
                value={form.state_code}
                onChange={handleFormChange}
                onBlur={() => checkField('state_code')}
                placeholder="e.g. 27"
                inputMode="numeric"
                maxLength={2}
              />
            </Field>

            <Field label="Address" className="full-width" error={fieldErrors.address}>
              <textarea
                name="address"
                value={form.address}
                onChange={handleFormChange}
                rows={2}
                placeholder="Full physical warehouse address"
              />
            </Field>

            <label className="checkbox-label">
              <input
                type="checkbox"
                name="is_active"
                checked={form.is_active}
                onChange={handleFormChange}
              />
              Active warehouse (available for new inventory transactions)
            </label>
          </div>

          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setShowForm(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined} id="btn-save-warehouse">
              <Icon name="save" size={16} /> {saving ? 'Saving...' : editingId ? 'Update Warehouse' : 'Save Warehouse'}
            </button>
          </div>
        </form>
      )}

      {/* Warehouse Table */}
      <div className="table-frame">
        <div className="table-meta">
          <span>
            {busy
              ? 'Loading warehouses...'
              : `${filteredWarehouses.length} warehouse${
                  filteredWarehouses.length === 1 ? '' : 's'
                }${filteredWarehouses.length !== warehouses.length ? ` (filtered from ${warehouses.length})` : ''}`}
          </span>
        </div>
        <div className="inv-filter-bar">
          <label className="filter-field">
            <Icon name="search" size={14} /> Search
            <input
              type="search"
              placeholder="Search warehouses by name, code, state..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="Search warehouses"
            />
          </label>
          <label className="filter-field">
            Status
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
            >
              <option value="all">All statuses</option>
              <option value="active">Active only</option>
              <option value="inactive">Inactive only</option>
            </select>
          </label>
        </div>

        {busy ? (
          <div className="loading-state"><Spinner label="Loading warehouses..." /></div>
        ) : filteredWarehouses.length === 0 ? (
          <EmptyState
            icon="warehouse"
            title={hasFilters ? 'No warehouses match the selected filters.' : 'No warehouses configured yet.'}
            body={hasFilters ? 'Try a different search or status.' : 'Add a warehouse to start holding stock.'}
            action={!hasFilters && isAdmin ? <button type="button" className="btn btn-primary" onClick={beginCreate}><Icon name="plus" size={16} /> Add Warehouse</button> : null}
          />
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Code</th>
                  <th>Location</th>
                  <th>Status</th>
                  <th className="stock-num">Products in Stock</th>
                  <th className="stock-num">Total Quantity</th>
                  <th className="stock-num">Inventory Value</th>
                  {isAdmin && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {filteredWarehouses.map((warehouse) => {
                  const isActive = warehouse.is_active !== false
                  return (
                    <tr key={warehouse.id || warehouse.warehouse} className={isActive ? '' : 'archived-row'}>
                      <td>
                        <strong>{warehouse.name}</strong>
                        {warehouse.is_sellable === false && (
                          <span className="stock-meta stock-meta-warning">Not sellable · held stock</span>
                        )}
                      </td>
                      <td>
                        <code>{warehouse.code}</code>
                      </td>
                      <td>
                        {warehouse.address ? (
                          <div>{warehouse.address}</div>
                        ) : null}
                        {warehouse.state && (
                          <div className="stock-meta">
                            {warehouse.state} {warehouse.state_code ? `(${warehouse.state_code})` : ''}
                          </div>
                        )}
                        {!warehouse.address && !warehouse.state && (
                          <span className="stock-muted">—</span>
                        )}
                      </td>
                      <td>
                        <StatusBadge status={isActive ? 'ACTIVE' : 'INACTIVE'} />
                      </td>
                      <td className="stock-num">{warehouse.product_count}</td>
                      <td className="stock-num">
                        {formatQuantity(warehouse.total_quantity, 'piece')}
                      </td>
                      <td className="stock-num">
                        <strong>{money(warehouse.total_value)}</strong>
                      </td>
                      {isAdmin && (
                        <td>
                          <div className="row-actions">
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => beginEdit(warehouse)}>
                              <Icon name="edit" size={14} /> Edit
                            </button>
                            <button
                              type="button"
                              className={`btn btn-ghost btn-sm${isActive ? ' inv-danger-action' : ''}`}
                              onClick={() => toggleStatus(warehouse)}
                            >
                              {isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}
