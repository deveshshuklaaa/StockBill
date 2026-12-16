import { useEffect, useRef, useState } from 'react'
import { apiErrorMessage } from '../api/client'
import { deleteBusinessLogo, fetchBusinessLogoBlob, uploadBusinessLogo } from '../api/settings'
import { useConfirm } from '../hooks/useConfirm'
import { useToast } from './Toast'
import { Icon } from './ui'

// Shop logo printed on invoices. Stored in the database (so backups carry
// it); the server validates PNG/JPEG, max 2 MB, and stores a resized PNG.
export default function LogoSettings({ hasLogo: initialHasLogo }) {
  const toast = useToast()
  const confirm = useConfirm()
  const [hasLogo, setHasLogo] = useState(Boolean(initialHasLogo))
  const [previewUrl, setPreviewUrl] = useState('')
  const [version, setVersion] = useState(0) // bump to reload the preview after a replace
  const [busy, setBusy] = useState(false)
  const fileInput = useRef(null)

  useEffect(() => {
    if (!hasLogo) {
      setPreviewUrl('')
      return undefined
    }
    let active = true
    let url = ''
    fetchBusinessLogoBlob()
      .then((blob) => {
        if (!active) return
        url = URL.createObjectURL(blob)
        setPreviewUrl(url)
      })
      .catch(() => { if (active) setPreviewUrl('') })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [hasLogo, version])

  async function upload(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setBusy(true)
    try {
      await uploadBusinessLogo(file)
      setHasLogo(true)
      setVersion((v) => v + 1)
      toast.success('Logo uploaded. It prints on every invoice, including reprints.')
    } catch (err) {
      const detail = err?.response?.data?.logo?.[0]
      toast.error(detail || apiErrorMessage(err, { action: 'uploading the logo' }))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    const ok = await confirm({
      title: 'Remove the shop logo?',
      body: 'Invoices will print without a logo until you upload one again.',
      tone: 'danger',
      confirmLabel: 'Remove',
    })
    if (!ok) return
    setBusy(true)
    try {
      await deleteBusinessLogo()
      setHasLogo(false)
      toast.success('Logo removed. Invoices print without a logo.')
    } catch (err) {
      toast.error(apiErrorMessage(err, { action: 'removing the logo' }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="record-form logo-settings" aria-label="Shop logo">
      <div className="form-heading">
        <div>
          <p className="eyebrow">Invoices</p>
          <h2>Shop logo</h2>
        </div>
      </div>
      <div className="logo-settings-body">
        <div className="logo-preview">
          {previewUrl
            ? <img src={previewUrl} alt="Current shop logo" />
            : <span>{hasLogo ? 'Loading…' : 'No logo'}</span>}
        </div>
        <div>
          <p className="field-help">PNG or JPEG, up to 2 MB. It is resized to at most 600 px and printed at the top left of every invoice.</p>
          <div className="logo-actions">
            <button type="button" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined} onClick={() => fileInput.current?.click()}>
              <Icon name="upload" size={16} /> {busy ? 'Working…' : hasLogo ? 'Replace logo' : 'Upload logo'}
            </button>
            {hasLogo && (
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={remove}>
                <Icon name="trash" size={16} /> Remove logo
              </button>
            )}
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg"
              aria-label="Logo file"
              onChange={upload}
              className="sr-only"
              tabIndex={-1}
            />
          </div>
        </div>
      </div>
    </section>
  )
}
