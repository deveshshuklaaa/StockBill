import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { fetchMeta } from '../api/meta'
import { useAuth } from '../context/AuthContext'
import StockBillLogo from './StockBillLogo'
import PageLoadingFallback from './PageLoadingFallback'
import { Icon } from './ui'

// Sidebar structure. Only admins see items flagged `admin`; a group with no
// visible items is not rendered.
const NAV_GROUPS = [
  { label: 'Overview', items: [
    { to: '/dashboard', label: 'Dashboard', icon: 'home' },
  ] },
  { label: 'Operations', items: [
    { to: '/invoices/new', label: 'New invoice', icon: 'plus' },
    { to: '/invoices', label: 'Invoices', icon: 'receipt' },
    { to: '/inventory', label: 'Inventory', icon: 'box' },
    { to: '/inventory/adjustments', label: 'Adjustments', icon: 'refresh' },
    { to: '/inventory/opening-stock', label: 'Opening Stock', icon: 'upload' },
    { to: '/inventory/transfers', label: 'Transfers', icon: 'truck' },
    { to: '/purchases', label: 'Purchases', icon: 'download', admin: true },
    { to: '/suppliers', label: 'Suppliers', icon: 'users', admin: true },
  ] },
  { label: 'Reports', items: [
    { to: '/reports/sales', label: 'Sales', icon: 'chart' },
    { to: '/reports/gstr1-hsn', label: 'GSTR-1 HSN', icon: 'file' },
    { to: '/reports/products', label: 'Product Sales', icon: 'box' },
    { to: '/reports/purchases', label: 'Purchase Summary', icon: 'download', admin: true },
    { to: '/reports/inventory', label: 'Stock Valuation', icon: 'rupee' },
    { to: '/reports/stock-movement', label: 'Stock Movement', icon: 'refresh' },
    { to: '/reports/top-products', label: 'Top Products', icon: 'chart' },
    { to: '/reports/customers', label: 'Customer Sales', icon: 'users', admin: true },
    { to: '/reports/tax', label: 'GST Summary', icon: 'file', admin: true },
    { to: '/reports/profit', label: 'Profit', icon: 'rupee', admin: true },
  ] },
  { label: 'Insights', items: [
    { to: '/insights', label: 'Sales trends', icon: 'chart', admin: true },
    { to: '/insights/margins', label: 'Margins', icon: 'rupee', admin: true },
    { to: '/insights/top-movers', label: 'Top movers', icon: 'chart', admin: true },
    { to: '/insights/receivables', label: 'Receivables', icon: 'users', admin: true },
    { to: '/insights/dead-stock', label: 'Dead stock', icon: 'box', admin: true },
    { to: '/insights/customers', label: 'Customer segments', icon: 'users', admin: true },
    { to: '/insights/reorder', label: 'Reorder suggestions', icon: 'box' },
    { to: '/insights/unusual', label: 'Unusual entries', icon: 'file', admin: true },
  ] },
  { label: 'Catalogue', items: [
    { to: '/products', label: 'Products', icon: 'box' },
    { to: '/catalogue', label: 'Catalogue', icon: 'file' },
    { to: '/customers', label: 'Customers', icon: 'users' },
  ] },
  { label: 'Configuration', admin: true, items: [
    { to: '/warehouses', label: 'Warehouses', icon: 'warehouse' },
    { to: '/settings/business', label: 'Business', icon: 'settings' },
    { to: '/settings/taxes', label: 'Taxes', icon: 'rupee' },
  ] },
  { label: 'Administration', admin: true, items: [
    { to: '/audit-logs', label: 'Audit Logs', icon: 'eye' },
  ] },
]

// The most specific nav entry that contains the current path is the only
// active one: /invoices/new highlights "New invoice", not "Invoices" too,
// while /invoices/12 (no entry of its own) still highlights "Invoices".
function activeNavTarget(pathname, targets) {
  let best = ''
  targets.forEach((to) => {
    const matches = pathname === to || pathname.startsWith(`${to}/`)
    if (matches && to.length > best.length) best = to
  })
  return best
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export default function AppShell() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const isAdmin = user?.role === 'admin'
  // Shop name from the Business Profile (via /api/meta/, signed-in only).
  const [shopName, setShopName] = useState('')
  // Below 850px the sidebar is an off-canvas drawer opened from the top bar.
  // The drawer is open only for the location it was opened at, so any
  // navigation closes it without an effect.
  const locationKey = `${location.pathname}${location.search}`
  const [drawerOpenAt, setDrawerOpenAt] = useState(null)
  const drawerOpen = drawerOpenAt === locationKey
  const menuButtonRef = useRef(null)
  const sidebarRef = useRef(null)

  useEffect(() => {
    let active = true
    fetchMeta()
      .then((meta) => { if (active) setShopName(meta?.business_name || '') })
      .catch(() => {})
    return () => { active = false }
  }, [])

  const closeDrawer = useCallback((restoreFocus = true) => {
    setDrawerOpenAt(null)
    if (restoreFocus) menuButtonRef.current?.focus()
  }, [])

  // Tapping the page you are already on changes no location, so close the
  // drawer explicitly (navigation elsewhere closes it via locationKey).
  const closeDrawerOnNav = () => { if (drawerOpen) closeDrawer(false) }

  // While open: Esc closes, Tab stays inside the drawer, focus moves in.
  useEffect(() => {
    if (!drawerOpen) return undefined
    const sidebar = sidebarRef.current
    sidebar?.querySelector(FOCUSABLE)?.focus()
    function onKeyDown(event) {
      if (event.key === 'Escape') { closeDrawer(); return }
      if (event.key !== 'Tab' || !sidebar) return
      const items = [...sidebar.querySelectorAll(FOCUSABLE)]
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [drawerOpen, closeDrawer])

  function signOut() {
    logout()
    navigate('/login')
  }

  const groups = NAV_GROUPS
    .filter((group) => !group.admin || isAdmin)
    .map((group) => ({ ...group, items: group.items.filter((item) => !item.admin || isAdmin) }))
    .filter((group) => group.items.length > 0)
  const activeTo = activeNavTarget(location.pathname, groups.flatMap((group) => group.items.map((item) => item.to)))

  return (
    <div className={drawerOpen ? 'app-shell drawer-open' : 'app-shell'}>
      <div className="shell-topbar">
        <button
          type="button"
          ref={menuButtonRef}
          className="shell-menu-button"
          aria-label="Open navigation menu"
          aria-expanded={drawerOpen}
          aria-controls="app-sidebar"
          onClick={() => setDrawerOpenAt(locationKey)}
        >
          <Icon name="menu" size={20} />
        </button>
        <Link to="/dashboard" className="brand-home-link" aria-label="StockBill home">
          <StockBillLogo tone="dark" iconSize={24} textSize={16} />
        </Link>
      </div>
      {drawerOpen && <div className="drawer-backdrop" aria-hidden="true" onClick={() => closeDrawer(false)} />}
      <aside className="sidebar" id="app-sidebar" ref={sidebarRef}>
        <button type="button" className="sidebar-close" aria-label="Close navigation menu" onClick={() => closeDrawer()}>
          <Icon name="x" size={18} />
        </button>
        <Link
          to="/dashboard"
          className="brand-lockup brand-home-link"
          title="Go to Dashboard"
          aria-label="Go to Dashboard"
          onClick={closeDrawerOnNav}
        >
          <div className="sidebar-brand">
            <StockBillLogo tone="dark" iconSize={28} textSize={18} />
            {shopName && <span className="sidebar-shop-name" data-testid="shop-name">{shopName}</span>}
          </div>
        </Link>
        <nav className="primary-nav" aria-label="Primary navigation">
          {groups.map((group) => (
            <div key={group.label} className="nav-group">
              <div className="workspace-label">{group.label}</div>
              {group.items.map((item) => {
                const active = item.to === activeTo
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={active ? 'nav-item active' : 'nav-item'}
                    aria-current={active ? 'page' : undefined}
                    onClick={closeDrawerOnNav}
                  >
                    <span className="nav-icon"><Icon name={item.icon} size={16} /></span> {item.label}
                  </Link>
                )
              })}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="account-block">
            <div className="avatar">{(user?.first_name || user?.username || 'U').slice(0, 1).toUpperCase()}</div>
            <div className="account-copy">
              <strong>{user?.username || user?.first_name}</strong>
              <span>{user?.role === 'admin' ? 'ADMINISTRATOR' : 'STAFF'}</span>
            </div>
          </div>
          <button type="button" className="logout-button" onClick={signOut}><Icon name="logout" size={16} /> Logout</button>
        </div>
      </aside>
      <main className="main-content">
        <Suspense fallback={<PageLoadingFallback />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  )
}
