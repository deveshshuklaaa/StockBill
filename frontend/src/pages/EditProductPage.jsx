import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import api, { apiErrorMessage } from '../api/client'
import StatusMessage from '../components/StatusMessage'
import ProductForm, {
  buildProductPayload,
  loadCategorySchema,
  loadCategoryOptions,
  productFormFromProduct,
} from '../components/ProductForm'
import { Icon, PageHeader, Spinner } from '../components/ui'
import { useToast } from '../components/Toast'
import { useAuth } from '../context/AuthContext'
import { focusFirstInvalid } from '../utils/formErrors'

export default function EditProductPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [product, setProduct] = useState(null)
  const [form, setForm] = useState(null)
  const [attributeValues, setAttributeValues] = useState({})
  const [categories, setCategories] = useState([])
  const [taxRates, setTaxRates] = useState([])
  const [schema, setSchema] = useState([])
  const [fieldErrors, setFieldErrors] = useState({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const [{ data: fetched }, options] = await Promise.all([
          api.get(`/products/${id}/`),
          loadCategoryOptions(),
        ])
        if (cancelled) return
        setProduct(fetched)
        setForm(productFormFromProduct(fetched))
        setAttributeValues({ ...(fetched.attributes || {}) })
        setCategories(options.categories)
        setTaxRates(options.taxRates)
        setSchema(await loadCategorySchema(fetched.catalogue_category))
      } catch (err) {
        if (!cancelled) setError(apiErrorMessage(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [id, isAdmin])

  async function save(event) {
    event.preventDefault()
    const formEl = event.currentTarget
    setSaving(true); setError(''); setFieldErrors({})
    const localErrors = ProductForm.validate(form, schema, attributeValues)
    if (Object.keys(localErrors).length) {
      setFieldErrors(localErrors); setSaving(false)
      focusFirstInvalid(event.currentTarget)
      return
    }

    const payload = buildProductPayload({ form, attributeValues })
    try {
      await api.patch(`/products/${id}/`, payload)
      toast.success('Product updated')
      navigate('/products')
    } catch (err) {
      if (err?.response?.status === 400) {
        const { fieldErrors: mapped, nonFieldError } = ProductForm.mapErrors(err, schema)
        setFieldErrors(mapped)
        if (nonFieldError) setError(nonFieldError)
        if (Object.keys(mapped).length) focusFirstInvalid(formEl)
        else if (!nonFieldError) toast.error(apiErrorMessage(err))
      } else toast.error(apiErrorMessage(err))
    } finally { setSaving(false) }
  }

  const backLink = <Link className="btn btn-ghost" to="/products"><Icon name="arrow-left" size={16} /> Back to products</Link>

  if (!isAdmin) return <section className="page-section">
    <PageHeader eyebrow="Inventory / catalogue" title="Edit product" />
    <StatusMessage>You do not have permission to edit products.</StatusMessage>
    {backLink}
  </section>

  if (loading) return <section className="page-section"><div className="loading-state"><Spinner label="Loading product..." /></div></section>
  if (error && !form) return <section className="page-section"><StatusMessage>{error}</StatusMessage>{backLink}</section>
  if (!form) return null

  return <section className="page-section">
    <PageHeader
      eyebrow="Inventory / catalogue"
      title="Edit product"
      subtitle={`${product?.name} · ID ${product?.id}${product?.sku ? ` · ${product.sku}` : ''}`}
      actions={backLink}
    />
    <StatusMessage>{error}</StatusMessage>
    <ProductForm
      mode="edit"
      form={form}
      setForm={setForm}
      attributeValues={attributeValues}
      setAttributeValues={setAttributeValues}
      categories={categories}
      taxRates={taxRates}
      schema={schema}
      fieldErrors={fieldErrors}
      onCancel={() => navigate('/products')}
      onSubmit={save}
      submitting={saving}
      submitLabel="Save changes"
    />
  </section>
}
