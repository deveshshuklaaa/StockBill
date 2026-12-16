import { useCallback, useEffect, useState } from 'react'
import api, { apiErrorMessage } from '../api/client'
import ProductForm from '../components/ProductForm'
import StatusMessage from '../components/StatusMessage'
import { EmptyState, Field, Icon, PageHeader, Spinner, StatusBadge } from '../components/ui'
import { useToast } from '../components/Toast'
import { useAuth } from '../context/AuthContext'
import { useConfirm } from '../hooks/useConfirm'
import { mapFieldErrors, focusFirstInvalid } from '../utils/formErrors'
import { required, validateForm } from '../utils/validators'


const DATA_TYPES = ['TEXT', 'INTEGER', 'DECIMAL', 'BOOLEAN', 'CHOICE', 'DATE']

const matches = (pattern, message) => (v) => (v && !pattern.test(String(v).trim()) ? message : null)
const decimalPlaces = (v) => {
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 && n <= 6 ? null : 'Enter a whole number from 0 to 6'
}

const CATEGORY_RULES = {
  code: [required, matches(/^[a-z0-9-]+$/, 'Use lowercase letters, digits and hyphens only')],
  name: [required],
}
const ATTRIBUTE_RULES = {
  code: [required, matches(/^[a-z0-9_]+$/, 'Use lowercase letters, digits and underscores only')],
  name: [required],
}

const emptyCategory = { code: '', name: '', description: '' }
const emptyAttribute = { code: '', name: '', data_type: 'TEXT', unit: '', decimal_places: '', description: '' }

export default function CataloguePage() {
  const { user } = useAuth()
  const toast = useToast()
  const confirm = useConfirm()
  const isAdmin = user?.role === 'admin'
  const [categories, setCategories] = useState([])
  const [attributes, setAttributes] = useState([])
  const [assignments, setAssignments] = useState([])
  const [selectedCategory, setSelectedCategory] = useState(null)
  const [categoryForm, setCategoryForm] = useState(emptyCategory)
  const [editingCategory, setEditingCategory] = useState(null)
  const [attributeForm, setAttributeForm] = useState(emptyAttribute)
  const [editingAttribute, setEditingAttribute] = useState(null)
  const [choiceForm, setChoiceForm] = useState({ attributeId: null, value: '', label: '' })
  const [busy, setBusy] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [categoryErrors, setCategoryErrors] = useState({})
  const [attributeErrors, setAttributeErrors] = useState({})
  const [choiceErrors, setChoiceErrors] = useState({})

  const load = useCallback(async () => {
    setBusy(true); setError('')
    try {
      const [cats, attrs] = await Promise.all([
        api.get('/categories/'),
        api.get('/attributes/'),
      ])
      setCategories(Array.isArray(cats.data) ? cats.data : cats.data?.results || [])
      setAttributes(Array.isArray(attrs.data) ? attrs.data : attrs.data?.results || [])
      if (selectedCategory) {
        const list = await api.get(`/categories/${selectedCategory}/attribute-assignments/`)
        setAssignments(Array.isArray(list.data) ? list.data : list.data?.results || [])
      }
    } catch (err) { setError(apiErrorMessage(err)) }
    finally { setBusy(false) }
  }, [selectedCategory])

  useEffect(() => { load() }, [load])

  async function selectCategory(categoryId) {
    setSelectedCategory(categoryId)
    try {
      const list = await api.get(`/categories/${categoryId}/attribute-assignments/`)
      setAssignments(Array.isArray(list.data) ? list.data : list.data?.results || [])
    } catch (err) { setError(apiErrorMessage(err)) }
  }

  // Server 400s land on their fields; anything else is a toast.
  function handleSaveError(err, setErrors, form) {
    const { fieldErrors, nonFieldError } = mapFieldErrors(err)
    if (err?.response?.status === 400 && Object.keys(fieldErrors).length) {
      setErrors(fieldErrors)
      if (nonFieldError) setError(nonFieldError)
      focusFirstInvalid(form)
    } else if (nonFieldError) {
      toast.error(nonFieldError)
    } else {
      toast.error(apiErrorMessage(err))
    }
  }

  function beginCategoryCreate() { setEditingCategory(null); setCategoryForm(emptyCategory); setCategoryErrors({}) }
  function beginCategoryEdit(category) {
    setEditingCategory(category.id)
    setCategoryErrors({})
    setCategoryForm({ code: category.code || '', name: category.name || '', description: category.description || '' })
  }

  async function saveCategory(event) {
    event.preventDefault(); setError('')
    const form = event.currentTarget
    const problems = validateForm(categoryForm, CATEGORY_RULES)
    setCategoryErrors(problems)
    if (Object.keys(problems).length) { focusFirstInvalid(form); return }
    setSaving(true)
    try {
      if (editingCategory) await api.patch(`/categories/${editingCategory}/`, categoryForm)
      else await api.post('/categories/', categoryForm)
      toast.success(editingCategory ? 'Category updated' : 'Category added')
      setCategoryForm(emptyCategory); setEditingCategory(null); await load()
    } catch (err) { handleSaveError(err, setCategoryErrors, form) }
    finally { setSaving(false) }
  }

  async function toggleCategoryActive(category) {
    try {
      await api.patch(`/categories/${category.id}/`, { is_active: !category.is_active })
      toast.success(category.is_active ? `${category.name} deactivated` : `${category.name} activated`)
      await load()
    } catch (err) { toast.error(apiErrorMessage(err)) }
  }

  function beginAttributeCreate() { setEditingAttribute(null); setAttributeForm(emptyAttribute); setAttributeErrors({}) }
  function beginAttributeEdit(attribute) {
    setEditingAttribute(attribute.id)
    setAttributeErrors({})
    setAttributeForm({
      code: attribute.code || '', name: attribute.name || '', data_type: attribute.data_type || 'TEXT',
      unit: attribute.unit || '', decimal_places: attribute.decimal_places ?? '',
      description: attribute.description || '',
    })
  }

  async function saveAttribute(event) {
    event.preventDefault(); setError('')
    const form = event.currentTarget
    const problems = validateForm(attributeForm, {
      ...ATTRIBUTE_RULES,
      ...(attributeForm.data_type === 'DECIMAL' ? { decimal_places: [required, decimalPlaces] } : {}),
    })
    setAttributeErrors(problems)
    if (Object.keys(problems).length) { focusFirstInvalid(form); return }
    setSaving(true)
    const payload = { ...attributeForm }
    if (payload.data_type === 'DECIMAL' && payload.decimal_places === '') payload.decimal_places = 3
    if (payload.data_type !== 'DECIMAL') payload.decimal_places = null
    try {
      if (editingAttribute) await api.patch(`/attributes/${editingAttribute}/`, payload)
      else await api.post('/attributes/', payload)
      toast.success(editingAttribute ? 'Attribute updated' : 'Attribute added')
      setAttributeForm(emptyAttribute); setEditingAttribute(null); await load()
    } catch (err) { handleSaveError(err, setAttributeErrors, form) }
    finally { setSaving(false) }
  }

  async function addChoice(event) {
    event.preventDefault(); setError('')
    const form = event.currentTarget
    const problems = validateForm(choiceForm, { value: [required] })
    setChoiceErrors(problems)
    if (Object.keys(problems).length) { focusFirstInvalid(form); return }
    setSaving(true)
    try {
      await api.post('/attribute-choices/', {
        attribute_definition: choiceForm.attributeId,
        value: choiceForm.value.trim(),
        label: choiceForm.label.trim() || choiceForm.value.trim(),
      })
      toast.success('Choice added')
      setChoiceForm({ attributeId: choiceForm.attributeId, value: '', label: '' })
      await load()
    } catch (err) { handleSaveError(err, setChoiceErrors, form) }
    finally { setSaving(false) }
  }

  async function assignAttribute(attributeDefinitionId) {
    if (!selectedCategory) return
    try {
      await api.post(`/categories/${selectedCategory}/attribute-assignments/`, {
        attribute_definition: attributeDefinitionId,
        display_order: assignments.length + 1,
      })
      toast.success('Attribute assigned')
      await selectCategory(selectedCategory)
    } catch (err) { toast.error(apiErrorMessage(err)) }
  }

  async function updateAssignment(assignmentId, patch) {
    try {
      await api.patch(`/categories/${selectedCategory}/attribute-assignments/${assignmentId}/`, patch)
      await selectCategory(selectedCategory)
    } catch (err) { toast.error(apiErrorMessage(err)) }
  }

  async function removeAssignment(assignmentId) {
    const ok = await confirm({
      title: 'Remove attribute?',
      body: 'Remove this attribute from the category? Products keep any values already saved.',
      tone: 'danger',
      confirmLabel: 'Remove',
    })
    if (!ok) return
    try {
      await api.delete(`/categories/${selectedCategory}/attribute-assignments/${assignmentId}/`)
      toast.success('Attribute removed from category')
      await selectCategory(selectedCategory)
    } catch (err) { toast.error(apiErrorMessage(err)) }
  }

  const selectedName = categories.find((c) => c.id === selectedCategory)?.name
  const unassigned = attributes.filter((attribute) => !assignments.some((a) => a.attribute_definition === attribute.id))

  return <section className="page-section">
    <PageHeader
      eyebrow="Catalogue / structure"
      title="Catalogue management"
      subtitle="Categories, attribute definitions, and per-category assignments that drive product forms."
    />
    <StatusMessage>{error}</StatusMessage>
    {busy ? <div className="loading-state"><Spinner label="Loading catalogue..." /></div> : <div className="catalogue-layout">
      <div className="table-frame">
        <div className="table-meta"><span>Categories</span><span className="table-note">{categories.length} total</span></div>
        {isAdmin && <form className="record-form" onSubmit={saveCategory} noValidate>
          <div className="form-grid">
            <Field label="Code" required error={categoryErrors.code} hint="Lowercase letters, digits, hyphens">
              <input name="code" value={categoryForm.code} onChange={(e) => setCategoryForm({ ...categoryForm, code: e.target.value })} placeholder="snacks" disabled={Boolean(editingCategory)} />
            </Field>
            <Field label="Name" required error={categoryErrors.name}>
              <input name="name" value={categoryForm.name} onChange={(e) => setCategoryForm({ ...categoryForm, name: e.target.value })} placeholder="Snacks & Namkeen" />
            </Field>
            <Field label="Description" className="full-width" error={categoryErrors.description}>
              <input name="description" value={categoryForm.description} onChange={(e) => setCategoryForm({ ...categoryForm, description: e.target.value })} placeholder="Packaged snacks, chips and namkeen" />
            </Field>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={beginCategoryCreate}>Clear</button>
            <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined}><Icon name={editingCategory ? 'save' : 'plus'} size={16} /> {editingCategory ? 'Update category' : 'Add category'}</button>
          </div>
        </form>}
        {categories.length === 0 ? <EmptyState icon="box" title="No categories yet." body={isAdmin ? 'Add a category above to start grouping products.' : undefined} /> :
        <div className="table-scroll"><table><thead><tr><th>Code</th><th>Name</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{categories.map((category) => <tr key={category.id} className={selectedCategory === category.id ? 'selected' : ''}>
            <td><code>{category.code}</code></td><td>{category.name}</td>
            <td><StatusBadge status={category.is_active ? 'ACTIVE' : 'INACTIVE'} /></td>
            <td><div className="row-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => selectCategory(category.id)}><Icon name="eye" size={14} /> Select</button>
              {isAdmin && <button type="button" className="btn btn-ghost btn-sm" onClick={() => beginCategoryEdit(category)}><Icon name="edit" size={14} /> Edit</button>}
              {isAdmin && <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggleCategoryActive(category)}>{category.is_active ? 'Deactivate' : 'Activate'}</button>}
            </div></td>
          </tr>)}</tbody></table></div>}
      </div>

      <div className="table-frame">
        <div className="table-meta"><span>Attribute definitions</span><span className="table-note">{attributes.length} total · shared across categories</span></div>
        {isAdmin && <form className="record-form" onSubmit={saveAttribute} noValidate>
          <div className="form-grid">
            <Field label="Code" required error={attributeErrors.code} hint="Lowercase letters, digits, underscores">
              <input value={attributeForm.code} onChange={(e) => setAttributeForm({ ...attributeForm, code: e.target.value })} placeholder="net_weight" disabled={Boolean(editingAttribute)} />
            </Field>
            <Field label="Name" required error={attributeErrors.name}>
              <input value={attributeForm.name} onChange={(e) => setAttributeForm({ ...attributeForm, name: e.target.value })} placeholder="Net weight" />
            </Field>
            <Field label="Data type" error={attributeErrors.data_type}>
              <select value={attributeForm.data_type} onChange={(e) => setAttributeForm({ ...attributeForm, data_type: e.target.value })} disabled={Boolean(editingAttribute)}>{DATA_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select>
            </Field>
            <Field label="Unit" error={attributeErrors.unit}>
              <input value={attributeForm.unit} onChange={(e) => setAttributeForm({ ...attributeForm, unit: e.target.value })} placeholder="kg, ml, mm" />
            </Field>
            {attributeForm.data_type === 'DECIMAL' && <Field label="Decimal places" required error={attributeErrors.decimal_places}>
              <input type="number" min="0" max="6" value={attributeForm.decimal_places} onChange={(e) => setAttributeForm({ ...attributeForm, decimal_places: e.target.value })} placeholder="3" />
            </Field>}
            <Field label="Description" className="full-width" error={attributeErrors.description}>
              <input value={attributeForm.description} onChange={(e) => setAttributeForm({ ...attributeForm, description: e.target.value })} placeholder="Weight of one pack, without packaging" />
            </Field>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={beginAttributeCreate}>Clear</button>
            <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined}><Icon name={editingAttribute ? 'save' : 'plus'} size={16} /> {editingAttribute ? 'Update attribute' : 'Add attribute'}</button>
          </div>
        </form>}
        {attributes.length === 0 ? <EmptyState icon="box" title="No attributes defined yet." body={isAdmin ? 'Add an attribute above, then assign it to a category.' : undefined} /> :
        <div className="table-scroll"><table><thead><tr><th>Attribute</th><th>Type</th><th>Unit</th><th>Choices</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{attributes.map((attribute) => <tr key={attribute.id}>
            <td><strong>{attribute.name}</strong><small><code>{attribute.code}</code></small></td>
            <td>{attribute.data_type}{attribute.data_type === 'DECIMAL' && attribute.decimal_places != null ? ` (${attribute.decimal_places}dp)` : ''}</td>
            <td>{attribute.unit || '-'}</td>
            <td>{attribute.choices?.length ? attribute.choices.map((choice) => choice.value).join(', ') : '-'}</td>
            <td><StatusBadge status={attribute.is_active ? 'ACTIVE' : 'INACTIVE'} /></td>
            <td><div className="row-actions">
              {isAdmin && <button type="button" className="btn btn-ghost btn-sm" onClick={() => beginAttributeEdit(attribute)}><Icon name="edit" size={14} /> Edit</button>}
              {isAdmin && attribute.data_type === 'CHOICE' && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setChoiceErrors({}); setChoiceForm({ attributeId: attribute.id, value: '', label: '' }) }}>Choices</button>}
            </div></td>
          </tr>)}</tbody></table></div>}
        {isAdmin && choiceForm.attributeId != null && <form className="record-form" onSubmit={addChoice} noValidate>
          <div className="form-heading"><div><p className="eyebrow">Choice values</p><h2>Add choice for {attributes.find((a) => a.id === choiceForm.attributeId)?.name}</h2></div></div>
          <div className="form-grid">
            <Field label="Value" required error={choiceErrors.value}>
              <input value={choiceForm.value} onChange={(e) => setChoiceForm({ ...choiceForm, value: e.target.value })} placeholder="spicy" />
            </Field>
            <Field label="Label" error={choiceErrors.label}>
              <input value={choiceForm.label} onChange={(e) => setChoiceForm({ ...choiceForm, label: e.target.value })} placeholder="Display label (defaults to value)" />
            </Field>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setChoiceForm({ attributeId: null, value: '', label: '' })}>Close</button>
            <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined}><Icon name="plus" size={16} /> Add choice</button>
          </div>
        </form>}
      </div>

      <div className="table-frame">
        <div className="table-meta"><span>Category assignments</span><span className="table-note">{selectedCategory ? `For ${selectedName || 'selected category'}` : 'Select a category first'}</span></div>
        {selectedCategory ? <div className="table-scroll"><table><thead><tr><th>Order</th><th>Attribute</th><th>Type</th><th>Required</th><th>Filterable</th><th>Invoice-visible</th>{isAdmin && <th>Actions</th>}</tr></thead>
          <tbody>{assignments.map((assignment) => <tr key={assignment.id}>
            <td><input className="assignment-order" type="number" min="1" value={assignment.display_order} onChange={(e) => updateAssignment(assignment.id, { display_order: Number(e.target.value) })} disabled={!isAdmin} aria-label={`Display order for ${assignment.attribute_name}`} /></td>
            <td><strong>{assignment.attribute_name}</strong><small><code>{assignment.attribute_code}</code></small></td>
            <td>{assignment.data_type}{assignment.unit ? ` (${assignment.unit})` : ''}</td>
            <td><input type="checkbox" checked={assignment.is_required} onChange={(e) => updateAssignment(assignment.id, { is_required: e.target.checked })} disabled={!isAdmin} aria-label={`Required for ${assignment.attribute_name}`} /></td>
            <td><input type="checkbox" checked={assignment.is_filterable} onChange={(e) => updateAssignment(assignment.id, { is_filterable: e.target.checked })} disabled={!isAdmin} aria-label={`Filterable for ${assignment.attribute_name}`} /></td>
            <td><input type="checkbox" checked={assignment.is_invoice_visible} onChange={(e) => updateAssignment(assignment.id, { is_invoice_visible: e.target.checked })} disabled={!isAdmin} aria-label={`Invoice visible for ${assignment.attribute_name}`} /></td>
            {isAdmin && <td><div className="row-actions"><button type="button" className="btn btn-ghost btn-sm inv-danger-action" onClick={() => removeAssignment(assignment.id)}><Icon name="trash" size={14} /> Remove</button></div></td>}
          </tr>)}</tbody></table></div>
          : <EmptyState icon="box" title="Select a category to manage its attribute assignments." />}
        {selectedCategory && isAdmin && <form className="record-form" onSubmit={(e) => { e.preventDefault(); const id = Number(e.target.elements.attribute_definition.value); if (id) assignAttribute(id) }}>
          <div className="form-grid">
            <Field label="Assign attribute" required hint={unassigned.length === 0 ? 'Every attribute is already assigned to this category.' : undefined}>
              <select name="attribute_definition" disabled={unassigned.length === 0}>{unassigned.map((attribute) => <option key={attribute.id} value={attribute.id}>{attribute.name} ({attribute.data_type})</option>)}</select>
            </Field>
          </div>
          <div className="form-actions"><button type="submit" className="btn btn-primary" disabled={saving || unassigned.length === 0}><Icon name="plus" size={16} /> Assign to category</button></div>
        </form>}
      </div>
    </div>}
  </section>
}
