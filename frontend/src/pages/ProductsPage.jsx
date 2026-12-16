import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import api, { apiErrorMessage } from '../api/client'
import StatusMessage from '../components/StatusMessage'
import ProductForm, {
  buildProductPayload,
  emptyProductForm,
  loadCategorySchema,
} from '../components/ProductForm'
import { EmptyState, Icon, PageHeader, Pagination, Spinner, StatusBadge } from '../components/ui'
import { useToast } from '../components/Toast'
import { useAuth } from '../context/AuthContext'
import { useConfirm } from '../hooks/useConfirm'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { formatNetWeight, formatStockWithBoxes } from '../utils/format'
import { focusFirstInvalid } from '../utils/formErrors'

function rows(data) { return Array.isArray(data) ? data : data?.results || [] }
function money(value) { return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }

// LOW_STOCK when on hand is at or below the threshold, OUT_OF_STOCK when nothing is left.
function stockStatus(product) {
  const onHand = Number(product.current_stock)
  if (!Number.isFinite(onHand)) return null
  if (onHand <= 0) return 'OUT_OF_STOCK'
  return onHand <= Number(product.low_stock_threshold) ? 'LOW_STOCK' : null
}

function formatAttributes(product) {
  const attributes = product?.attributes || {}
  const parts = []
  const weight = formatNetWeight(attributes.net_weight)
  if (weight) parts.push(weight)
  const box = product?.units_per_master_box ?? attributes.units_per_master_box
  if (box) parts.push(`${box} per M.Box`)
  return parts.join(' · ')
}

export default function ProductsPage() {
  const { user } = useAuth()
  const toast = useToast()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const isAdmin = user?.role === 'admin'
  const [products, setProducts] = useState([])
  const [categories, setCategories] = useState([])
  const [taxRates, setTaxRates] = useState([])
  const [schema, setSchema] = useState([])
  const [form, setForm] = useState(emptyProductForm)
  const [attributeValues, setAttributeValues] = useState({})
  const [showForm, setShowForm] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput.trim(), 300)
  const [prevSearch, setPrevSearch] = useState(search)
  const [categoryFilter, setCategoryFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('active')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const latestLoad = useRef(0)
  const formContainerRef = useRef(null)
  const firstInputRef = useRef(null)

  const pageSize = 25

  // Scroll to form and focus first input when creation form is displayed
  useEffect(() => {
    if (showForm) {
      formContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      const firstInput = firstInputRef.current || formContainerRef.current?.querySelector('input[name="name"]')
      firstInput?.focus()
    }
  }, [showForm])

  // The search box is debounced (300ms); a changed search term goes back to page 1
  // in the same render so the load effect below runs exactly once per change.
  if (prevSearch !== search) { setPrevSearch(search); setPage(1) }

  async function loadProducts(pageToLoad = 1) {
    setBusy(true); setError('')
    const requestId = ++latestLoad.current
    try {
      const params = { page: pageToLoad }
      if (search) params.search = search
      if (categoryFilter) params.category = categoryFilter
      if (statusFilter) params.is_active = statusFilter === 'active' ? 'true' : 'false'
      const { data } = await api.get('/products/', { params })
      if (requestId !== latestLoad.current) return // superseded by a newer request
      setProducts(rows(data))
      setTotal(Number(data.count ?? rows(data).length ?? 0))
    } catch (err) {
      if (requestId !== latestLoad.current) return
      // The current page fell out of range (e.g. filtering shrank the result
      // set); fall back to page 1 instead of showing a dead-end error.
      if (err?.response?.status === 404 && pageToLoad > 1) { setPage(1); return }
      setError(apiErrorMessage(err))
    } finally {
      if (requestId === latestLoad.current) setBusy(false)
    }
  }

  useEffect(() => {
    loadProducts(page)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, search, categoryFilter, statusFilter])

  useEffect(() => {
    api.get('/categories/').then(({ data }) => setCategories(rows(data))).catch(() => {})
    api.get('/tax-rates/').then(({ data }) => setTaxRates(rows(data))).catch(() => {})
  }, [])

  // Load the attribute schema whenever the form category changes.
  useEffect(() => {
    const categoryId = form.catalogue_category
    if (!categoryId) { setSchema([]); return }
    let cancelled = false
    loadCategorySchema(categoryId).then((loaded) => { if (!cancelled) setSchema(loaded) })
    return () => { cancelled = true }
  }, [form.catalogue_category])

  const pageOf = (page - 1) * pageSize
  const lastOnPage = Math.min(pageOf + products.length, total)
  const hasFilters = Boolean(search || categoryFilter || statusFilter !== 'active')

  function beginCreate() {
    if (!showForm) {
      setForm(emptyProductForm)
      setAttributeValues({})
      setFieldErrors({})
      setShowForm(true)
    } else {
      formContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      const firstInput = firstInputRef.current || formContainerRef.current?.querySelector('input[name="name"]')
      firstInput?.focus()
    }
  }

  function beginEdit(product) {
    navigate(`/products/${product.id}/edit`)
  }

  async function save(event) {
    event.preventDefault(); setSaving(true); setError(''); setFieldErrors({})
    const localErrors = ProductForm.validate(form, schema, attributeValues)
    if (Object.keys(localErrors).length) {
      setFieldErrors(localErrors); setSaving(false)
      focusFirstInvalid(formContainerRef.current)
      return
    }

    const payload = buildProductPayload({ form, attributeValues })
    try {
      await api.post('/products/', payload)
      setShowForm(false)
      setForm(emptyProductForm)
      setAttributeValues({})
      setFieldErrors({})
      toast.success('Product saved')
      await loadProducts(page)
    } catch (err) {
      if (err?.response?.status === 400) {
        const { fieldErrors: mapped, nonFieldError } = ProductForm.mapErrors(err, schema)
        setFieldErrors(mapped)
        if (nonFieldError) setError(nonFieldError)
        if (Object.keys(mapped).length) focusFirstInvalid(formContainerRef.current)
        else if (!nonFieldError) toast.error(apiErrorMessage(err))
      } else toast.error(apiErrorMessage(err))
    } finally { setSaving(false) }
  }

  async function archive(product) {
    const ok = await confirm({
      title: `Archive ${product.name}?`,
      body: 'It stays in history but cannot be sold until reactivated.',
      tone: 'danger',
      confirmLabel: 'Archive',
    })
    if (!ok) return
    try { await api.delete(`/products/${product.id}/`); toast.success(`${product.name} archived`); await loadProducts(page) }
    catch (err) { toast.error(apiErrorMessage(err)) }
  }

  async function reactivate(product) {
    try { await api.patch(`/products/${product.id}/`, { is_active: true }); toast.success(`${product.name} reactivated`); await loadProducts(page) }
    catch (err) { toast.error(apiErrorMessage(err)) }
  }

  return <section className="page-section">
    <PageHeader
      eyebrow="Inventory / catalogue"
      title="Products"
      subtitle="Metadata-driven catalogue with category-specific attributes."
      actions={isAdmin && <button type="button" className="btn btn-primary" onClick={beginCreate}><Icon name="plus" size={16} /> Add product</button>}
    />
    <StatusMessage>{error}</StatusMessage>

    {showForm && isAdmin && (
      <div ref={formContainerRef} className="product-form-container">
        <ProductForm
          mode="create"
          form={form}
          setForm={setForm}
          attributeValues={attributeValues}
          setAttributeValues={setAttributeValues}
          categories={categories}
          taxRates={taxRates}
          schema={schema}
          fieldErrors={fieldErrors}
          firstInputRef={firstInputRef}
          onCancel={() => {
            setShowForm(false)
            setForm(emptyProductForm)
            setAttributeValues({})
            setFieldErrors({})
          }}
          onSubmit={save}
          submitting={saving}
          submitLabel="Save product"
        />
      </div>
    )}

    <div className="table-frame">
      <div className="table-meta">
        <span>{busy ? 'Loading products...' : `${total === 0 ? 0 : pageOf + 1}–${lastOnPage} of ${total} products`}</span>
      </div>
      <div className="inv-filter-bar">
        <label className="filter-field"><Icon name="search" size={14} /> Search<input type="search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Name, SKU, brand" aria-label="Search products" /></label>
        <label className="filter-field">Category<select value={categoryFilter} onChange={(e) => { setCategoryFilter(e.target.value); setPage(1) }} aria-label="Filter by category"><option value="">All</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="filter-field">Status<select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1) }} aria-label="Filter by status"><option value="active">Active</option><option value="inactive">Archived</option><option value="">All</option></select></label>
      </div>
      {busy ? <div className="loading-state"><Spinner label="Loading products..." /></div>
        : products.length === 0 ? <EmptyState
            icon="box"
            title={hasFilters ? 'No products match your filters.' : 'No products yet.'}
            body={hasFilters ? 'Try a different search or clear the filters.' : 'Add your first product to start tracking stock.'}
            action={!hasFilters && isAdmin ? <button type="button" className="btn btn-primary" onClick={beginCreate}><Icon name="plus" size={16} /> Add product</button> : null}
          />
        : <div className="table-scroll"><table>
        <thead><tr><th>Product</th><th>SKU</th><th>Category</th><th>Brand</th><th className="inv-num">MRP</th><th className="inv-num">Stock</th><th>Tax</th><th>Status</th>{isAdmin && <th aria-label="Actions" />}</tr></thead>
        <tbody>{products.map((product) => { const stockLevel = stockStatus(product); return <tr key={product.id} className={product.is_active ? '' : 'archived-row'}>
          <td className="product-name-cell"><strong>{product.name}</strong><small className="attribute-summary">{formatAttributes(product)}</small></td>
          <td className="cell-nowrap"><code>{product.sku || '-'}</code></td>
          <td>{product.category_name || '-'}</td>
          <td>{product.brand || '-'}</td>
          <td className="inv-num">{product.mrp != null ? money(product.mrp) : '-'}</td>
          <td className="inv-num">{formatStockWithBoxes(product.current_stock, product)}{stockLevel && <> <StatusBadge status={stockLevel} label={stockLevel === 'OUT_OF_STOCK' ? 'Out of stock' : 'Low stock'} /></>}</td>
          <td><span className="tax-chip">{product.tax_rate != null ? `${Number(product.tax_rate).toFixed(0)}%` : '-'}</span></td>
          <td><StatusBadge status={product.is_active ? 'ACTIVE' : 'ARCHIVED'} /></td>
          {isAdmin && <td><div className="row-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => beginEdit(product)}><Icon name="edit" size={14} /> Edit</button>
            {product.is_active
              ? <button type="button" className="btn btn-ghost btn-sm inv-danger-action" onClick={() => archive(product)}><Icon name="trash" size={14} /> Archive</button>
              : <button type="button" className="btn btn-ghost btn-sm" onClick={() => reactivate(product)}><Icon name="refresh" size={14} /> Reactivate</button>}
          </div></td>}
        </tr> })}</tbody>
      </table></div>}
      <Pagination page={page} count={total} pageSize={pageSize} onPageChange={setPage} />
    </div>
  </section>
}
