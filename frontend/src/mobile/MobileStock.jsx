import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { apiErrorMessage } from '../api/client'
import { fetchProducts, rows } from '../api/inventory'
import StatusMessage from '../components/StatusMessage'
import { formatStockWithBoxes, variantSummary } from '../utils/format'
import { Empty, ScreenHeader, SearchField } from './ui'

// Same rule as the dashboard's stock alerts (billing/reports.py): a
// threshold is set and sellable stock is at or below it.
export function isLowStock(product) {
  const threshold = Number(product?.low_stock_threshold)
  return threshold > 0 && Number(product?.current_stock) <= threshold
}

// The low-stock filter needs every product, not one page: the catalogue is
// a single shop's, so walk the pages (25 each) with the same search.
async function fetchAllActiveProducts(search) {
  const all = []
  for (let page = 1; page <= 40; page += 1) {
    const data = await fetchProducts({ page, is_active: 'true', search })
    all.push(...rows(data))
    if (!data?.next) break
  }
  return all
}

// Stock: product cards with current sellable stock (Product.current_stock,
// which the inventory service keeps as the sellable-warehouse total).
export default function MobileStock() {
  const [searchParams, setSearchParams] = useSearchParams()
  const lowOnly = searchParams.get('low') === '1'
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [products, setProducts] = useState([])
  const [hasNext, setHasNext] = useState(false)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const latest = useRef(0)

  useEffect(() => {
    const request = ++latest.current
    setBusy(true); setError('')
    const load = lowOnly
      ? fetchAllActiveProducts(search).then((all) => {
        const low = all.filter(isLowStock).sort((a, b) => Number(a.current_stock) - Number(b.current_stock))
        return { list: low, next: false, count: low.length, replace: true }
      })
      : fetchProducts({ page, is_active: 'true', search }).then((data) => ({
        list: rows(data), next: Boolean(data?.next), count: Number(data?.count ?? rows(data).length), replace: page === 1,
      }))
    load
      .then(({ list, next, count, replace }) => {
        if (request !== latest.current) return
        setProducts((current) => (replace ? list : [...current, ...list]))
        setHasNext(next)
        setTotal(count)
      })
      .catch((err) => { if (request === latest.current) setError(apiErrorMessage(err)) })
      .finally(() => { if (request === latest.current) setBusy(false) })
  }, [page, search, lowOnly])

  function setLowOnly(value) {
    setPage(1)
    const next = new URLSearchParams(searchParams)
    if (value) next.set('low', '1'); else next.delete('low')
    setSearchParams(next, { replace: true })
  }

  return <section className="m-screen">
    <ScreenHeader eyebrow="Sellable stock" title="Stock" />
    <StatusMessage>{error}</StatusMessage>
    <SearchField label="Search stock" placeholder="Product name, SKU or brand" onSearch={(value) => { if (value !== search) { setSearch(value); setPage(1) } }} />
    <div className="m-chips m-filter-chips" role="group" aria-label="Stock filter">
      <button type="button" className={!lowOnly ? 'm-chip selected' : 'm-chip'} aria-pressed={!lowOnly} onClick={() => setLowOnly(false)}>All products</button>
      <button type="button" className={lowOnly ? 'm-chip selected m-chip-warn' : 'm-chip'} aria-pressed={lowOnly} onClick={() => setLowOnly(true)}>Low stock</button>
    </div>
    <p className="m-count">{busy && page === 1 ? 'Loading stock…' : lowOnly ? `${total} product${total === 1 ? '' : 's'} at or below threshold` : `${total} product${total === 1 ? '' : 's'}`}</p>

    {!(busy && page === 1) && products.length === 0 ? <Empty>{lowOnly ? 'Nothing is running low.' : search ? 'No products match your search.' : 'No products yet.'}</Empty> : <ul className="m-list">
      {products.map((product) => {
        const low = isLowStock(product)
        const empty = Number(product.current_stock) <= 0
        return <li key={product.id} className={low ? 'm-card m-stock-card m-stock-low' : 'm-card m-stock-card'}>
          <span className="m-card-main">
            <span className="m-card-title">{product.name}</span>
            <span className="m-card-sub">{variantSummary(product)}</span>
          </span>
          <span className="m-stock-qty">
            <strong className={empty ? 'm-qty m-qty-out' : low ? 'm-qty m-qty-low' : 'm-qty'}>{formatStockWithBoxes(product.current_stock, product)}</strong>
            {low && <span className="m-pill m-pill-warn">Low · min {Number(product.low_stock_threshold).toLocaleString('en-IN')}</span>}
          </span>
        </li>
      })}
    </ul>}
    {hasNext && !lowOnly && <button type="button" className="m-btn m-btn-block" disabled={busy} onClick={() => setPage((p) => p + 1)}>{busy ? 'Loading…' : 'Load more'}</button>}
  </section>
}
