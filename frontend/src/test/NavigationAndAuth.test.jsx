import { render, screen } from '@testing-library/react'
import api from '../api/client'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LoginPage from '../pages/LoginPage'
import ProtectedRoute from '../components/ProtectedRoute'
import AppShell from '../components/AppShell'

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom')
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  }
})

const mockLogin = vi.fn()
const mockLogout = vi.fn()
let authContextState = {
  token: null,
  user: null,
  loading: false,
  authError: '',
  login: mockLogin,
  logout: mockLogout,
}

vi.mock('../context/AuthContext', () => ({
  useAuth: () => authContextState,
}))

vi.mock('../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
  apiErrorMessage: vi.fn((err) => err?.response?.data?.detail || 'Login failed.'),
}))

describe('Authentication and Navigation Improvements', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authContextState = {
      token: null,
      user: null,
      loading: false,
      authError: '',
      login: mockLogin,
      logout: mockLogout,
    }
  })

  describe('Post-Login Redirect to Dashboard', () => {
    it('redirects Admin user to /dashboard after successful login by default', async () => {
      const user = userEvent.setup()
      mockLogin.mockResolvedValueOnce({
        token: 'token-admin',
        user: { id: 1, username: 'admin', role: 'admin' },
      })

      render(
        <MemoryRouter initialEntries={['/login']}>
          <LoginPage />
        </MemoryRouter>
      )

      await user.type(screen.getByLabelText(/username/i), 'admin')
      await user.type(screen.getByLabelText(/^password/i), 'secret123')
      await user.click(screen.getByRole('button', { name: /sign in/i }))

      expect(mockLogin).toHaveBeenCalledWith('admin', 'secret123')
      expect(mockNavigate).toHaveBeenCalledWith('/dashboard', { replace: true })
    })

    it('redirects Staff user to /dashboard after successful login by default', async () => {
      const user = userEvent.setup()
      mockLogin.mockResolvedValueOnce({
        token: 'token-staff',
        user: { id: 2, username: 'staff1', role: 'staff' },
      })

      render(
        <MemoryRouter initialEntries={['/login']}>
          <LoginPage />
        </MemoryRouter>
      )

      await user.type(screen.getByLabelText(/username/i), 'staff1')
      await user.type(screen.getByLabelText(/^password/i), 'secret123')
      await user.click(screen.getByRole('button', { name: /sign in/i }))

      expect(mockLogin).toHaveBeenCalledWith('staff1', 'secret123')
      expect(mockNavigate).toHaveBeenCalledWith('/dashboard', { replace: true })
    })

    it('lands on /dashboard even if the user was trying to access a specific page', async () => {
      const user = userEvent.setup()
      mockLogin.mockResolvedValueOnce({
        token: 'token-admin',
        user: { id: 1, username: 'admin', role: 'admin' },
      })

      const locationState = { from: { pathname: '/customers' } }

      render(
        <MemoryRouter initialEntries={[{ pathname: '/login', state: locationState }]}>
          <LoginPage />
        </MemoryRouter>
      )

      await user.type(screen.getByLabelText(/username/i), 'admin')
      await user.type(screen.getByLabelText(/^password/i), 'secret123')
      await user.click(screen.getByRole('button', { name: /sign in/i }))

      expect(mockNavigate).toHaveBeenCalledWith('/dashboard', { replace: true })
      expect(mockNavigate).not.toHaveBeenCalledWith('/customers', expect.anything())
    })

    it('does not redirect when login credentials are invalid', async () => {
      const user = userEvent.setup()
      mockLogin.mockRejectedValueOnce(new Error('Invalid credentials'))
      authContextState.authError = 'Invalid credentials'

      render(
        <MemoryRouter initialEntries={['/login']}>
          <LoginPage />
        </MemoryRouter>
      )

      await user.type(screen.getByLabelText(/username/i), 'admin')
      await user.type(screen.getByLabelText(/^password/i), 'wrongpass')
      await user.click(screen.getByRole('button', { name: /sign in/i }))

      expect(mockLogin).toHaveBeenCalledWith('admin', 'wrongpass')
      expect(mockNavigate).not.toHaveBeenCalled()
      expect(screen.getByText(/invalid credentials/i)).toBeInTheDocument()
    })
  })

  describe('Login form validation', () => {
    it('marks both fields as required with placeholders and autocomplete hints', () => {
      render(<MemoryRouter><LoginPage /></MemoryRouter>)
      const username = screen.getByLabelText(/username/i)
      const password = screen.getByLabelText(/^password/i)
      expect(username).toBeRequired()
      expect(password).toBeRequired()
      expect(username).toHaveAttribute('autocomplete', 'username')
      expect(password).toHaveAttribute('autocomplete', 'current-password')
      expect(username).toHaveAttribute('placeholder')
      expect(password).toHaveAttribute('placeholder')
    })

    it('shows and hides the password with the eye toggle', async () => {
      const user = userEvent.setup()
      render(<MemoryRouter><LoginPage /></MemoryRouter>)
      const password = screen.getByLabelText(/^password/i)
      await user.type(password, 'secret')
      expect(password).toHaveAttribute('type', 'password')
      await user.click(screen.getByRole('button', { name: 'Show password' }))
      expect(password).toHaveAttribute('type', 'text')
      expect(password).toHaveValue('secret')
      await user.click(screen.getByRole('button', { name: 'Hide password' }))
      expect(password).toHaveAttribute('type', 'password')
    })

    it('does not call login with empty fields and says what is missing', async () => {
      const user = userEvent.setup()
      render(<MemoryRouter><LoginPage /></MemoryRouter>)
      await user.click(screen.getByRole('button', { name: /sign in/i }))
      expect(await screen.findAllByText('This field is required')).toHaveLength(2)
      expect(mockLogin).not.toHaveBeenCalled()
      expect(screen.getByLabelText(/username/i)).toHaveFocus()
    })
  })

  describe('ProtectedRoute Behavior', () => {
    it('redirects unauthenticated users to /login preserving from state', () => {
      authContextState.token = null

      render(
        <MemoryRouter initialEntries={['/products']}>
          <Routes>
            <Route element={<ProtectedRoute />}>
              <Route path="/products" element={<div>Products Content</div>} />
            </Route>
            <Route path="/login" element={<div>Login Page</div>} />
          </Routes>
        </MemoryRouter>
      )

      expect(screen.getByText('Login Page')).toBeInTheDocument()
      expect(screen.queryByText('Products Content')).not.toBeInTheDocument()
    })

    it('renders protected child routes when authenticated', () => {
      authContextState.token = 'valid-token'
      authContextState.user = { id: 1, username: 'admin', role: 'admin' }

      render(
        <MemoryRouter initialEntries={['/products']}>
          <Routes>
            <Route element={<ProtectedRoute />}>
              <Route path="/products" element={<div>Products Content</div>} />
            </Route>
            <Route path="/login" element={<div>Login Page</div>} />
          </Routes>
        </MemoryRouter>
      )

      expect(screen.getByText('Products Content')).toBeInTheDocument()
    })
  })

  describe('StockBill logo as Home Button', () => {
    it('renders the StockBill lockup and the shop name as a link to /dashboard', async () => {
      authContextState.token = 'valid-token'
      authContextState.user = { id: 1, username: 'admin', role: 'admin' }
      api.get.mockImplementation((url) => Promise.resolve(
        url === '/meta/' ? { data: { environment: 'production', business_name: 'Sharma General Store' } } : { data: {} }
      ))

      render(
        <MemoryRouter initialEntries={['/products']}>
          <AppShell />
        </MemoryRouter>
      )

      const logoLink = screen.getByRole('link', { name: /go to dashboard/i })
      expect(logoLink).toBeInTheDocument()
      expect(logoLink).toHaveAttribute('href', '/dashboard')
      expect(logoLink).toHaveAttribute('title', 'Go to Dashboard')
      expect(logoLink).toHaveClass('brand-home-link')
      expect(logoLink).toHaveTextContent('StockBill')
      expect(await screen.findByTestId('shop-name')).toHaveTextContent('Sharma General Store')
      expect(api.get).toHaveBeenCalledWith('/meta/')
      expect(logoLink).not.toHaveTextContent(/divya/i)
    })

    it('works correctly for staff users without showing admin-only nav links', () => {
      authContextState.token = 'valid-token'
      authContextState.user = { id: 2, username: 'staff1', role: 'staff' }

      render(
        <MemoryRouter initialEntries={['/invoices']}>
          <AppShell />
        </MemoryRouter>
      )

      const logoLink = screen.getByRole('link', { name: /go to dashboard/i })
      expect(logoLink).toBeInTheDocument()
      expect(logoLink).toHaveAttribute('href', '/dashboard')

      // Staff should see general operational links in navigation
      const nav = screen.getByRole('navigation', { name: /primary navigation/i })
      expect(nav).toHaveTextContent(/dashboard/i)
      expect(nav).toHaveTextContent(/invoices/i)

      // Staff should not see admin-only links
      expect(nav).not.toHaveTextContent(/purchases/i)
      expect(nav).not.toHaveTextContent(/suppliers/i)
    })
  })

  describe('Sidebar active item and drawer', () => {
    function renderShell(path) {
      authContextState.token = 'valid-token'
      authContextState.user = { id: 1, username: 'admin', role: 'admin' }
      api.get.mockResolvedValue({ data: {} })
      return render(
        <MemoryRouter initialEntries={[path]}>
          <AppShell />
        </MemoryRouter>
      )
    }
    const activeLinks = () => screen.getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page')

    it('highlights only "New invoice" on /invoices/new, not "Invoices" too', () => {
      renderShell('/invoices/new')
      const active = activeLinks()
      expect(active).toHaveLength(1)
      expect(active[0]).toHaveTextContent('New invoice')
      expect(active[0]).toHaveClass('active')
      expect(screen.getByRole('link', { name: 'Invoices' })).not.toHaveClass('active')
    })

    it('keeps "Invoices" active on an invoice detail page that has no nav entry of its own', () => {
      renderShell('/invoices/12')
      const active = activeLinks()
      expect(active).toHaveLength(1)
      expect(active[0]).toHaveTextContent('Invoices')
    })

    it.each([
      ['/inventory/transfers', 'Transfers'],
      ['/inventory/adjustments', 'Adjustments'],
      ['/inventory/opening-stock', 'Opening Stock'],
      ['/purchases', 'Purchases'],
      ['/reports/gstr1-hsn', 'GSTR-1 HSN'],
      ['/inventory', 'Inventory'],
    ])('highlights exactly one item on %s', (path, label) => {
      renderShell(path)
      const active = activeLinks()
      expect(active).toHaveLength(1)
      expect(active[0]).toHaveTextContent(label)
    })

    it('opens the navigation drawer from the menu button and closes it with Escape', async () => {
      const user = userEvent.setup()
      renderShell('/dashboard')
      const menuButton = screen.getByRole('button', { name: 'Open navigation menu' })
      expect(menuButton).toHaveAttribute('aria-expanded', 'false')
      expect(menuButton).toHaveAttribute('aria-controls', 'app-sidebar')

      await user.click(menuButton)
      expect(menuButton).toHaveAttribute('aria-expanded', 'true')
      expect(document.querySelector('.app-shell')).toHaveClass('drawer-open')
      // Focus moves into the drawer.
      expect(document.getElementById('app-sidebar').contains(document.activeElement)).toBe(true)

      await user.keyboard('{Escape}')
      expect(menuButton).toHaveAttribute('aria-expanded', 'false')
      expect(document.querySelector('.app-shell')).not.toHaveClass('drawer-open')
      expect(menuButton).toHaveFocus()
    })

    it('closes the drawer when the backdrop is clicked and when a nav link is followed', async () => {
      const user = userEvent.setup()
      renderShell('/dashboard')
      const shell = document.querySelector('.app-shell')

      await user.click(screen.getByRole('button', { name: 'Open navigation menu' }))
      await user.click(document.querySelector('.drawer-backdrop'))
      expect(shell).not.toHaveClass('drawer-open')

      await user.click(screen.getByRole('button', { name: 'Open navigation menu' }))
      expect(shell).toHaveClass('drawer-open')
      await user.click(screen.getByRole('link', { name: 'Customers' }))
      expect(shell).not.toHaveClass('drawer-open')
    })

    it('gives every nav entry an icon instead of a letter', () => {
      renderShell('/dashboard')
      const nav = screen.getByRole('navigation', { name: /primary navigation/i })
      expect(nav.querySelectorAll('.nav-symbol')).toHaveLength(0)
      nav.querySelectorAll('a.nav-item').forEach((link) => {
        expect(link.querySelector('svg')).not.toBeNull()
      })
    })
  })
})
