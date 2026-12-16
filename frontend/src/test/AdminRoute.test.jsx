import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminRoute from '../components/AdminRoute'

const useAuth = vi.hoisted(() => vi.fn())
vi.mock('../context/AuthContext', () => ({ useAuth }))

function renderGuard() {
  return render(<MemoryRouter initialEntries={['/insights']}>
    <Routes>
      <Route path="/" element={<p>Home page</p>} />
      <Route element={<AdminRoute />}>
        <Route path="/insights" element={<p>Secret insights</p>} />
      </Route>
    </Routes>
  </MemoryRouter>)
}

describe('AdminRoute', () => {
  beforeEach(() => useAuth.mockReset())

  it('redirects staff to "/"', () => {
    useAuth.mockReturnValue({ user: { role: 'staff' }, loading: false })
    renderGuard()
    expect(screen.getByText('Home page')).toBeInTheDocument()
    expect(screen.queryByText('Secret insights')).not.toBeInTheDocument()
  })

  it('renders the outlet for an admin (role or normalized_role)', () => {
    useAuth.mockReturnValue({ user: { role: 'admin' }, loading: false })
    const { unmount } = renderGuard()
    expect(screen.getByText('Secret insights')).toBeInTheDocument()
    unmount()
    useAuth.mockReturnValue({ user: { role: 'x', normalized_role: 'admin' }, loading: false })
    renderGuard()
    expect(screen.getByText('Secret insights')).toBeInTheDocument()
  })

  it('shows a spinner while auth is loading', () => {
    useAuth.mockReturnValue({ user: null, loading: true })
    renderGuard()
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.queryByText('Home page')).not.toBeInTheDocument()
  })
})
