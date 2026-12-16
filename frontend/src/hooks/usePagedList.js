import { useCallback, useEffect, useRef, useState } from 'react'

// usePagedList(fetchFn, params) -> { rows, count, page, setPage, loading, error, reload }
// fetchFn({ ...params, page }) returns a DRF page ({count,next,results}), a bare array, or an axios
// response wrapping either. Stale responses are ignored. Changing params resets to page 1.
const unwrap = (res) => (res && typeof res === 'object' && 'data' in res && !Array.isArray(res) && !('results' in res) ? res.data : res)

export function usePagedList(fetchFn, params = {}) {
  const [page, setPage] = useState(1)
  const [state, setState] = useState({ rows: [], count: 0, loading: true, error: '' })
  const [nonce, setNonce] = useState(0)
  const requestId = useRef(0)
  const fetchRef = useRef(fetchFn)
  fetchRef.current = fetchFn

  const paramsKey = JSON.stringify(params ?? {})
  const lastKey = useRef(paramsKey)

  useEffect(() => {
    if (lastKey.current !== paramsKey) {
      lastKey.current = paramsKey
      if (page !== 1) { setPage(1); return undefined }
    }
    const id = ++requestId.current
    setState((s) => ({ ...s, loading: true, error: '' }))
    Promise.resolve()
      .then(() => fetchRef.current({ ...JSON.parse(paramsKey), page }))
      .then((res) => {
        if (id !== requestId.current) return
        const data = unwrap(res)
        const rows = Array.isArray(data) ? data : (data?.results ?? [])
        const count = Array.isArray(data) ? data.length : (data?.count ?? rows.length)
        setState({ rows, count, loading: false, error: '' })
      })
      .catch((err) => {
        if (id !== requestId.current) return
        const detail = err?.response?.data?.detail
        setState({ rows: [], count: 0, loading: false, error: (typeof detail === 'string' && detail) || err?.message || 'Could not load data.' })
      })
    return () => { requestId.current += 1 }
  }, [paramsKey, page, nonce])

  const reload = useCallback(() => setNonce((n) => n + 1), [])

  return { ...state, page, setPage, reload }
}

export default usePagedList
