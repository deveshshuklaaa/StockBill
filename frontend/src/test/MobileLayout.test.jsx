import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { activeTab } from '../mobile/MobileShell'
import { NewInvoiceRoute, Responsive, ResponsiveShell } from '../mobile/Responsive'
import { installMatchMedia } from './matchMedia'

const mockLogout = vi.fn()
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { username: 'owner', role: 'admin' }, token: 't', loading: false, logout: mockLogout }),
}))
vi.mock('../api/meta', () => ({ fetchMeta: vi.fn().mockResolvedValue({ business_name: 'Test Traders' }) }))
vi.mock('../mobile/MobileNewOrder', () => ({ default: () => <h1>Mobile new order</h1> }))

function Where() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname + location.search}</output>
}

function page(name) { return <><h1>{name}</h1><Where /></> }

function renderAt(path) {
  return render(<MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/login" element={<h1>Login</h1>} />
      <Route element={<ResponsiveShell />}>
        <Route path="/dashboard" element={<Responsive desktop={page('Desktop dashboard')} mobile={page('Mobile home')} />} />
        <Route path="/invoices" element={page('Orders list')} />
        <Route path="/invoices/new" element={<NewInvoiceRoute desktop={page('Desktop invoice editor')} />} />
        <Route path="/customers" element={page('Customers list')} />
        <Route path="/inventory" element={page('Stock list')} />
        <Route path="/reports/sales" element={page('Sales report')} />
      </Route>
    </Routes>
  </MemoryRouter>)
}

let media
afterEach(() => { media?.restore(); media = null })
beforeEach(() => { vi.clearAllMocks() })

describe('breakpoint layout switch', () => {
  it('keeps the desktop sidebar layout above the breakpoint', async () => {
    media = installMatchMedia(false)
    renderAt('/dashboard')
    expect(await screen.findByRole('heading', { name: 'Desktop dashboard' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('mobile-shell')).not.toBeInTheDocument()
  })

  it('renders the mobile shell and screen at phone widths, on the same URL', async () => {
    media = installMatchMedia(true)
    renderAt('/dashboard')
    expect(await screen.findByRole('heading', { name: 'Mobile home' })).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/dashboard')
    expect(screen.getByRole('navigation', { name: 'Mobile navigation' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Primary navigation' })).not.toBeInTheDocument()
  })

  it('switches layout live when the viewport crosses the breakpoint', async () => {
    media = installMatchMedia(false)
    renderAt('/dashboard')
    expect(await screen.findByRole('heading', { name: 'Desktop dashboard' })).toBeInTheDocument()

    media.setViewportMatches(true)
    expect(await screen.findByRole('heading', { name: 'Mobile home' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Mobile navigation' })).toBeInTheDocument()

    media.setViewportMatches(false)
    expect(await screen.findByRole('heading', { name: 'Desktop dashboard' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).not.toBeInTheDocument()
  })

  it('treats a browser without matchMedia as desktop', async () => {
    const original = window.matchMedia
    delete window.matchMedia
    try {
      renderAt('/dashboard')
      expect(await screen.findByRole('heading', { name: 'Desktop dashboard' })).toBeInTheDocument()
    } finally {
      if (original) window.matchMedia = original
    }
  })

  it('keeps the full desktop editor for draft edits and corrections on a phone', async () => {
    media = installMatchMedia(true)
    renderAt('/invoices/new?edit=7')
    expect(await screen.findByRole('heading', { name: 'Desktop invoice editor' })).toBeInTheDocument()
  })
})

describe('mobile bottom navigation', () => {
  beforeEach(() => { media = installMatchMedia(true) })

  it('shows Home, Orders, Customers, Stock and a central New action', async () => {
    renderAt('/dashboard')
    const nav = await screen.findByRole('navigation', { name: 'Mobile navigation' })
    const links = within(nav).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual(['Home', 'Orders', 'New', 'Customers', 'Stock'])
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'New order' })).toHaveAttribute('href', '/invoices/new')
  })

  it('navigates between tabs and marks the active one', async () => {
    const user = userEvent.setup()
    renderAt('/dashboard')
    const nav = await screen.findByRole('navigation', { name: 'Mobile navigation' })

    await user.click(within(nav).getByRole('link', { name: 'Customers' }))
    expect(await screen.findByRole('heading', { name: 'Customers list' })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Customers' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current')

    await user.click(within(nav).getByRole('link', { name: 'Stock' }))
    expect(await screen.findByRole('heading', { name: 'Stock list' })).toBeInTheDocument()

    await user.click(within(nav).getByRole('link', { name: 'Orders' }))
    expect(await screen.findByRole('heading', { name: 'Orders list' })).toBeInTheDocument()
  })

  it('opens the mobile New order screen from the + New action', async () => {
    const user = userEvent.setup()
    renderAt('/customers')
    const nav = await screen.findByRole('navigation', { name: 'Mobile navigation' })
    await user.click(within(nav).getByRole('link', { name: 'New order' }))
    expect(await screen.findByRole('heading', { name: 'Mobile new order' })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'New order' })).toHaveClass('active')
  })

  it('reaches the other pages and Log out through the menu', async () => {
    const user = userEvent.setup()
    renderAt('/dashboard')
    await user.click(await screen.findByRole('button', { name: 'Open menu' }))
    const menu = screen.getByRole('dialog', { name: 'Menu' })
    await user.click(within(menu).getByRole('link', { name: 'Sales' }))
    expect(await screen.findByRole('heading', { name: 'Sales report' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    await user.click(screen.getByRole('button', { name: 'Log out' }))
    expect(mockLogout).toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: 'Login' })).toBeInTheDocument()
  })

  it('shows the shop name in the top bar', async () => {
    renderAt('/dashboard')
    expect(await screen.findByTestId('shop-name')).toHaveTextContent('Test Traders')
  })
})

describe('activeTab', () => {
  it('groups URLs under their tab', () => {
    expect(activeTab('/dashboard')).toBe('home')
    expect(activeTab('/invoices')).toBe('orders')
    expect(activeTab('/invoices/12')).toBe('orders')
    expect(activeTab('/invoices/new')).toBe('new')
    expect(activeTab('/customers/4')).toBe('customers')
    expect(activeTab('/inventory/adjustments')).toBe('stock')
    expect(activeTab('/settings/business')).toBe('')
  })
})
